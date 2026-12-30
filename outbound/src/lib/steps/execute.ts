import { assertNotPaused } from "@/lib/programs/service";
import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { todayIn, type IsoDate } from "@/lib/calendar/dates";
import { addWorkingDays, nextValidDate } from "@/lib/calendar/working-calendar";
import { loadCalendarContext } from "@/lib/calendar/context";
import { scheduleTouches, weekStart, type Touch } from "@/lib/caps/schedule";
import { pullForwardBlock } from "@/lib/caps/pull-forward";
import { loadPlanningContext, loadScheduledTouches } from "@/lib/campaigns/context";
import { datesForTriggeredTrack, tracksToStart } from "@/lib/campaigns/triggers";
import { ActionError, canEdit } from "@/lib/campaigns/actions";
import { logActivity } from "@/lib/activity/log";
import { hasUnresolvedToken, resolveTokens, tokenContext } from "@/lib/copy-tokens";
import { buildDraftMime, gmailDraftLink, toBase64Url } from "@/lib/google/mime";
import { createDraft, getThread, GoogleAuthError, senderFor, updateDraft } from "@/lib/google/gmail";
import { checkBeforeDraft, type SendingNotice } from "@/lib/sending/guard";
import { recordSend } from "@/lib/sending/log";
import { bodyText, stripQuoted } from "@/lib/responses/parse";
import type { SessionUser } from "@/lib/auth/session";

/**
 * Executing steps from Today (PRD M5). A person triggers every touch: these actions
 * prepare (a Gmail draft, text to copy) and record (done, skipped, snoozed). Email can also go
 * out from the app itself, but only on a click or a queue someone approved (see lib/sending/app-send.ts).
 * Any teammate may mark a step done for someone else; it is logged as theirs.
 */

const OPEN_STEP = ["upcoming", "due", "overdue"];

async function loadStep(db: SupabaseClient, stepId: string) {
  const { data: step } = await db.from("steps").select("*").eq("id", stepId).is("deleted_at", null).maybeSingle();
  if (!step) throw new ActionError("Step not found", 404);
  const [{ data: campaign }, { data: contact }, { data: track }] = await Promise.all([
    db.from("campaigns").select("id, account_id, owner_id, status").eq("id", step.campaign_id).single(),
    db.from("contacts").select("id, full_name, title, email, linkedin_url, phone, bounced, do_not_contact, exclude, engagement_status").eq("id", step.contact_id).single(),
    db.from("contact_tracks").select("*").eq("id", step.track_id).single(),
  ]);
  const { data: account } = await db.from("accounts").select("id, name").eq("id", campaign!.account_id).single();
  return { step, campaign: campaign!, contact: contact!, track: track!, account: account! };
}

/** The text a person will actually send: edited body with tokens resolved. */
export async function preparedCopy(db: SupabaseClient, stepId: string, mailboxId?: string | null) {
  const s = await loadStep(db, stepId);
  // The name the copy is signed with: the shared mailbox's person when there is one (Mouli writes as Sid).
  const from = s.step.assignee_id ? await senderFor(db, s.step.assignee_id, { mailboxId: mailboxId ?? s.step.send_from_mailbox_id }).catch(() => null) : null;
  const sender = from ? { id: from.operatorId, name: from.name, email: from.email, mailboxId: from.mailboxId } : null;
  const ctx = tokenContext(s.contact, s.account.name, sender?.name ?? "");
  const subject = s.step.subject ? resolveTokens(s.step.subject, ctx) : null;
  const body = resolveTokens((s.step.channel === "call" ? s.step.call_script : s.step.body) ?? "", ctx);
  const unresolved = hasUnresolvedToken(`${subject ?? ""}\n${body}`);
  return { ...s, sender, subject, body, unresolved };
}

export type DraftOptions = { mailboxId?: string | null; override?: boolean };

export async function createGmailDraftForStep(db: SupabaseClient, user: SessionUser, stepId: string, opts: DraftOptions = {}) {
  let p = await preparedCopy(db, stepId);
  if (p.step.channel !== "email") throw new ActionError("Only email steps create Gmail drafts");
  if (!OPEN_STEP.includes(p.step.status)) throw new ActionError("This step is already closed");
  await assertNotPaused(db, p.account.id);
  // Someone else's email: only a manager or admin may handle it, and only through a shared inbox (the next check below).
  const forOthers = p.step.assignee_id !== user.id;
  if (forOthers && user.role !== "admin" && user.role !== "manager") throw new ActionError(`This email is sent by ${p.sender?.name ?? "someone else"}, so the draft goes in their Gmail. Ask them, or reassign the step to yourself.`, 403);
  if (p.contact.do_not_contact || p.contact.exclude) throw new ActionError("This contact is marked do not contact");
  if (!p.contact.email || p.contact.bounced) throw new ActionError("This contact has no working email. Switch the step to LinkedIn.");
  if (p.unresolved) throw new ActionError("Fix the placeholder in the copy before creating the draft");
  if (!p.subject?.trim()) throw new ActionError("Add a subject first");

  // Daily limit, paused inboxes and the core domain rule, before anything is written to Gmail.
  const { data: last } = await db.from("steps").select("sent_from").eq("contact_id", p.contact.id).eq("channel", "email").eq("status", "done").not("sent_from", "is", null).order("completed_at", { ascending: false }).limit(1).maybeSingle();
  const check = await checkBeforeDraft(db, user, { id: stepId, contactId: p.contact.id, assigneeId: p.step.assignee_id as string, sendFromMailboxId: p.step.send_from_mailbox_id, gmailThreadId: p.step.gmail_thread_id }, { mailboxId: opts.mailboxId, override: opts.override, lastSentFrom: (last?.sent_from as string | null) ?? null });
  const mailboxId = check.inbox.mailboxId;
  if (forOthers && !mailboxId) throw new ActionError(`This email goes from ${p.sender?.name ?? "someone"}'s own Gmail, so only they can send it. Reassign the step to yourself or send it from a shared inbox.`, 403);
  // A different inbox may write as a different person, so the copy is resolved again for it.
  if (mailboxId !== (p.sender?.mailboxId ?? null)) p = await preparedCopy(db, stepId, mailboxId);
  const switched = (p.step.sent_from ?? null) !== null && String(p.step.sent_from).toLowerCase() !== check.inbox.email.toLowerCase();

  const from = await senderFor(db, p.step.assignee_id, { mailboxId });
  let token: string;
  try {
    token = await from.token();
  } catch (e) {
    throw new ActionError((e as GoogleAuthError).message, 409);
  }
  const optout = check.firstTouch && check.cfg.optoutLine ? `\n\n${check.cfg.optoutLine}` : "";
  const raw = toBase64Url(buildDraftMime({ from: `${from.name} <${from.email}>`, to: p.contact.email, toName: p.contact.full_name, subject: p.subject ?? "", body: `${p.body}${optout}` }));

  // One draft per step, always: update the existing draft rather than make a second. A draft in another inbox is left behind and a new one made.
  const threadId = switched ? null : p.step.gmail_thread_id;
  let draft = p.step.gmail_draft_id && !switched ? await updateDraft(token, p.step.gmail_draft_id, raw, threadId) : null;
  if (!draft) draft = await createDraft(token, raw, threadId);

  const { error: saveErr } = await db.from("steps").update({
    gmail_draft_id: draft.id,
    gmail_message_id: draft.message.id,
    gmail_thread_id: draft.message.threadId,
    sent_body: null,
    sent_from: from.email,
    send_from_mailbox_id: mailboxId,
  }).eq("id", stepId);
  if (saveErr) throw new ActionError(`The draft was made in Gmail but could not be saved: ${saveErr.message}`, 500);
  await logActivity(db, { entityType: "step", entityId: stepId, action: "gmail_draft_created", actorId: user.id, after: { draftId: draft.id, from: from.email } });
  const notice: SendingNotice = check.notice;
  return { draftId: draft.id, link: gmailDraftLink(from.email, draft.message.id), from: from.email, fromName: from.name, notice, mailboxId, assigneeId: p.step.assignee_id as string };
}

export async function markDone(db: SupabaseClient, user: SessionUser, stepId: string, opts: { note?: string | null; callOutcome?: "connected" | "voicemail" | "no_answer" | null; sentBody?: string | null; sentAt?: string | null; sentFrom?: string | null } = {}) {
  const s = await loadStep(db, stepId);
  if (!OPEN_STEP.includes(s.step.status)) throw new ActionError("This step is already closed");
  const now = new Date().toISOString();
  const before = { status: s.step.status, completed_at: null, completed_by: null, outcome_note: s.step.outcome_note, call_outcome: s.step.call_outcome };

  await db.from("steps").update({
    status: "done",
    completed_at: now,
    completed_by: user.id,
    outcome_note: opts.note?.slice(0, 500) ?? null,
    call_outcome: opts.callOutcome ?? null,
    ...(opts.sentBody ? { sent_body: opts.sentBody } : {}),
  }).eq("id", stepId);

  // Every email that goes out is counted against the address it left from.
  if (s.step.channel === "email") {
    await recordSend(db, { stepId, assigneeId: s.step.assignee_id, userId: user.id, sentFrom: opts.sentFrom ?? (s.step.sent_from as string | null), sentAt: opts.sentAt ?? now, firstTouch: s.contact.engagement_status === "not_contacted" });
  }

  // Track and contact roll-ups.
  const { data: open } = await db.from("steps").select("due_date").eq("track_id", s.track.id).in("status", OPEN_STEP).is("deleted_at", null).order("due_date").limit(1);
  const done = (s.track.current_step_no ?? 0) + 1;
  await db.from("contact_tracks").update({
    current_step_no: Math.max(done, s.step.sequence_no),
    last_touch_at: now,
    next_step_at: open?.[0]?.due_date ?? null,
    status: open?.length ? s.track.status : s.track.status === "active" ? "completed" : s.track.status,
  }).eq("id", s.track.id);
  if (s.contact.engagement_status === "not_contacted") await db.from("contacts").update({ engagement_status: "contacted" }).eq("id", s.contact.id);

  await logActivity(db, { entityType: "step", entityId: stepId, action: "done", actorId: user.id, before, after: { status: "done", onBehalfOf: s.step.assignee_id !== user.id ? s.step.assignee_id : undefined } });
  const started = await startWaitingTracks(db, s.campaign.id, { kind: "step_done", contactId: s.contact.id, sequenceNo: s.step.sequence_no }, todayIn());
  return { started };
}

export async function skipStep(db: SupabaseClient, user: SessionUser, stepId: string, reason: string) {
  const s = await loadStep(db, stepId);
  if (!OPEN_STEP.includes(s.step.status)) throw new ActionError("This step is already closed");
  if (!canEdit(user, s.campaign.owner_id) && s.step.assignee_id !== user.id) throw new ActionError("Only the sender, owner, admins or the manager can skip this step", 403);
  if (!reason.trim()) throw new ActionError("Say why you're skipping it");
  await db.from("steps").update({ status: "skipped", skip_reason: reason.slice(0, 300) }).eq("id", stepId);
  await logActivity(db, { entityType: "step", entityId: stepId, action: "skipped", actorId: user.id, before: { status: s.step.status, skip_reason: s.step.skip_reason }, after: { status: "skipped", skip_reason: reason } });
}

export async function snoozeStep(db: SupabaseClient, user: SessionUser, stepId: string, days: 1 | 2 | 3) {
  const s = await loadStep(db, stepId);
  if (!OPEN_STEP.includes(s.step.status)) throw new ActionError("This step is already closed");
  if (![1, 2, 3].includes(days)) throw new ActionError("Snooze is 1, 2 or 3 working days");
  const today = todayIn();
  const { data: contact } = await db.from("contacts").select("country").eq("id", s.contact.id).single();
  const ctx = await loadCalendarContext(db, [Number(today.slice(0, 4)), Number(today.slice(0, 4)) + 1]);
  const scope = { country: contact?.country, assigneeId: s.step.assignee_id };
  const from: IsoDate = !s.step.due_date || s.step.due_date < today ? today : s.step.due_date;
  const date = addWorkingDays(from, days, scope, ctx);
  const before = { due_date: s.step.due_date, scheduled_date: s.step.scheduled_date, status: s.step.status, snooze_count: s.step.snooze_count };
  await db.from("steps").update({ due_date: date, scheduled_date: date, status: "upcoming", snooze_count: (s.step.snooze_count ?? 0) + 1 }).eq("id", stepId);
  await logActivity(db, { entityType: "step", entityId: stepId, action: "snoozed", actorId: user.id, before, after: { due_date: date } });
  return { date };
}

/**
 * "Do today" from Tasks: move a future step to today, if the plan's rules allow
 * it (earlier steps finished, working day, one touch per person a day, weekly caps).
 */
export async function pullForward(db: SupabaseClient, user: SessionUser, stepId: string) {
  const s = await loadStep(db, stepId);
  if (!OPEN_STEP.includes(s.step.status)) throw new ActionError("This step is already closed");
  if (!canEdit(user, s.campaign.owner_id) && s.step.assignee_id !== user.id) throw new ActionError("You can move steps on your own accounts or assigned to you", 403);
  if (s.track.status !== "active") throw new ActionError(s.track.status === "not_started" ? "This person's track hasn't started yet. It waits on a trigger." : `This person's track is ${s.track.status.replace("_", " ")}`);
  const p = await loadPlanningContext(db);
  const today = p.today;
  const wk = weekStart(today);
  const [{ data: siblings }, { data: contact }, scheduled, { data: doneRows }] = await Promise.all([
    db.from("steps").select("id, sequence_no").eq("track_id", s.track.id).in("status", OPEN_STEP).is("deleted_at", null).neq("id", stepId),
    db.from("contacts").select("country").eq("id", s.contact.id).single(),
    loadScheduledTouches(db, wk),
    db.from("steps").select("id, campaign_id, contact_id, assignee_id, completed_by, channel, completed_at").eq("status", "done").gte("completed_at", `${wk}T00:00:00`),
  ]);
  // What already happened this week counts toward the caps too.
  const campIds = [...new Set((doneRows ?? []).map((d) => d.campaign_id))];
  const { data: camps } = campIds.length ? await db.from("campaigns").select("id, account_id").in("id", campIds) : { data: [] as Array<{ id: string; account_id: string }> };
  const accountOf = new Map((camps ?? []).map((c) => [c.id, c.account_id]));
  const done: Touch[] = (doneRows ?? []).map((d) => ({
    key: d.id, date: d.completed_at!.slice(0, 10), contactId: d.contact_id, accountId: accountOf.get(d.campaign_id) ?? "",
    assigneeId: d.assignee_id ?? d.completed_by ?? "", channel: d.channel,
  }));
  const block = pullForwardBlock({
    step: { id: stepId, sequenceNo: s.step.sequence_no, dueDate: s.step.due_date, contactId: s.contact.id, accountId: s.campaign.account_id, assigneeId: s.step.assignee_id ?? s.campaign.owner_id, channel: s.step.channel, country: contact?.country ?? null },
    today,
    openSequenceNos: (siblings ?? []).map((x) => x.sequence_no),
    existing: [...scheduled, ...done],
    caps: p.caps,
    ctx: p.ctx,
  });
  if (block) throw new ActionError(block, 409);
  const before = { due_date: s.step.due_date, scheduled_date: s.step.scheduled_date, status: s.step.status, moved_reason: s.step.moved_reason, moved_from_date: s.step.moved_from_date };
  await db.from("steps").update({ due_date: today, scheduled_date: today, status: "due", moved_from_date: s.step.due_date, moved_reason: `Pulled forward from ${s.step.due_date} by ${user.name.split(" ")[0]}` }).eq("id", stepId);
  await db.from("contact_tracks").update({ next_step_at: today }).eq("id", s.track.id);
  await logActivity(db, { entityType: "step", entityId: stepId, action: "pulled_forward", actorId: user.id, before, after: { due_date: today } });
  return { date: today, from: s.step.due_date };
}

/** 10-second undo for done, skip and snooze: restores the step from the activity log. */
export async function undoStepAction(db: SupabaseClient, user: SessionUser, stepId: string) {
  const { data: last } = await db.from("activity_log").select("id, action, before, at, actor_id")
    .eq("entity_type", "step").eq("entity_id", stepId).in("action", ["done", "skipped", "snoozed", "pulled_forward"])
    .order("at", { ascending: false }).limit(1).maybeSingle();
  if (!last || last.actor_id !== user.id || Date.now() - new Date(last.at).getTime() > 120_000) throw new ActionError("Nothing to undo");
  await db.from("steps").update(last.before as Record<string, unknown>).eq("id", stepId);
  await logActivity(db, { entityType: "step", entityId: stepId, action: `undo_${last.action}`, actorId: user.id, after: last.before });
}

/** Starts tracks waiting on a reply or a finished step: real dates, caps and collisions applied. */
export async function startWaitingTracks(db: SupabaseClient, campaignId: string, event: Parameters<typeof tracksToStart>[1], eventDate: IsoDate) {
  const { data: waiting } = await db.from("contact_tracks").select("id, contact_id, assignee_id, start_trigger_type, trigger_from_contact_id, trigger_step_index, delay_working_days")
    .eq("campaign_id", campaignId).eq("status", "not_started").neq("start_trigger_type", "fixed");
  const ids = tracksToStart((waiting ?? []).map((t) => ({ trackId: t.id, type: t.start_trigger_type, fromContactId: t.trigger_from_contact_id, stepIndex: t.trigger_step_index })), event);
  if (!ids.length) return 0;

  const p = await loadPlanningContext(db);
  const existing = await loadScheduledTouches(db, p.today);
  const { data: campaign } = await db.from("campaigns").select("account_id").eq("id", campaignId).single();

  for (const t of (waiting ?? []).filter((w) => ids.includes(w.id))) {
    const { data: steps } = await db.from("steps").select("id, offset_working_days, channel, assignee_id").eq("track_id", t.id).is("deleted_at", null).in("status", OPEN_STEP);
    const { data: contact } = await db.from("contacts").select("country").eq("id", t.contact_id).single();
    const scope = { country: contact?.country, assigneeId: t.assignee_id };
    const from = nextValidDate(eventDate < p.today ? p.today : eventDate, {}, p.ctx);
    const planned = datesForTriggeredTrack((steps ?? []).map((s) => ({ id: s.id, offset: s.offset_working_days ?? 0 })), from, t.delay_working_days ?? 2, scope, p.ctx);
    const { scheduled } = scheduleTouches(
      planned.steps.map((x) => ({ key: x.id, date: x.date, contactId: t.contact_id, accountId: campaign!.account_id, assigneeId: steps!.find((s) => s.id === x.id)!.assignee_id ?? t.assignee_id, channel: steps!.find((s) => s.id === x.id)!.channel, country: contact?.country })),
      existing,
      p.caps,
      p.ctx,
    );
    for (const sch of scheduled) {
      await db.from("steps").update({ due_date: sch.date, scheduled_date: sch.date, original_date: sch.movedFrom ?? sch.date, moved_reason: sch.movedFrom ? `Moved from ${sch.movedFrom} (team limits)` : null }).eq("id", sch.key);
      existing.push(sch);
    }
    await db.from("contact_tracks").update({ status: "active", start_date: scheduled[0]?.date ?? planned.startDate, next_step_at: scheduled[0]?.date ?? null }).eq("id", t.id);
    if (t.assignee_id) await db.from("notifications").insert({ user_id: t.assignee_id, type: "track_started", entity_type: "contact_track", entity_id: t.id, message: "A waiting track just started" });
  }
  return ids.length;
}

/**
 * Send in Gmail: after the compose pop-up opens, the page asks this every few
 * seconds. The moment the draft's thread holds a sent message, the step is
 * Done (with the text actually sent) and Done today goes up.
 */
export async function checkStepSent(db: SupabaseClient, user: SessionUser, stepId: string) {
  const { data: step } = await db.from("steps").select("id, status, assignee_id, gmail_thread_id, channel, send_from_mailbox_id").eq("id", stepId).maybeSingle();
  if (!step) throw new ActionError("Step not found", 404);
  if (step.status === "done") return { sent: true, already: true };
  if (step.channel !== "email" || !step.gmail_thread_id || !step.assignee_id) return { sent: false };
  let token: string;
  try {
    token = await (await senderFor(db, step.assignee_id, { mailboxId: step.send_from_mailbox_id })).token();
  } catch (e) {
    throw new ActionError((e as GoogleAuthError).message, 409);
  }
  const thread = await getThread(token, step.gmail_thread_id);
  const sentMsg = thread?.messages.find((m) => m.labelIds?.includes("SENT") && !m.labelIds?.includes("DRAFT"));
  if (!sentMsg) return { sent: false };
  const res = await markDone(db, user, stepId, { sentBody: stripQuoted(bodyText(sentMsg.payload)) || null, note: "Sent from Gmail", sentAt: sentMsg.internalDate ? new Date(Number(sentMsg.internalDate)).toISOString() : null });
  await db.from("steps").update({ gmail_message_id: sentMsg.id }).eq("id", stepId);
  return { sent: true, started: res.started };
}

/** What the Tasks side panel shows next to a step: the person's track, the last message, and the account's week. */
export async function stepContext(db: SupabaseClient, stepId: string) {
  const s = await loadStep(db, stepId);
  const today = todayIn();
  const wk = weekStart(today);
  const wkEnd = addWorkingDays(wk, 4, {}, await loadCalendarContext(db, [Number(today.slice(0, 4)), Number(today.slice(0, 4)) + 1]));
  const [{ data: track }, { data: account }, { data: camps }, { count: replies }] = await Promise.all([
    db.from("steps").select("id, sequence_no, channel, status, due_date, completed_at, subject, sent_body, body").eq("track_id", s.track.id).is("deleted_at", null).neq("status", "superseded").order("sequence_no"),
    db.from("accounts").select("id, name, tier, owner_id").eq("id", s.campaign.account_id).single(),
    db.from("campaigns").select("id, job, objective").eq("account_id", s.campaign.account_id).is("deleted_at", null),
    db.from("responses").select("id", { count: "exact", head: true }).eq("contact_id", s.contact.id),
  ]);
  const campIds = (camps ?? []).map((c) => c.id);
  const { data: weekSteps } = campIds.length
    ? await db.from("steps").select("id, contact_id, channel, status, due_date, completed_at").in("campaign_id", campIds).is("deleted_at", null).in("status", [...OPEN_STEP, "done"])
        .or(`and(due_date.gte.${wk},due_date.lte.${wkEnd}),completed_at.gte.${wk}T00:00:00`)
    : { data: [] as Array<{ id: string; contact_id: string; channel: string; status: string; due_date: string | null; completed_at: string | null }> };
  const contactIds = [...new Set((weekSteps ?? []).map((w) => w.contact_id))];
  const { data: names } = contactIds.length ? await db.from("contacts").select("id, full_name").in("id", contactIds) : { data: [] as Array<{ id: string; full_name: string }> };
  const nameOf = new Map((names ?? []).map((n) => [n.id, n.full_name]));
  const prev = (track ?? []).filter((t) => t.status === "done" && t.sequence_no < s.step.sequence_no).pop() ?? null;
  const campaign = (camps ?? []).find((c) => c.id === s.campaign.id);
  return {
    contact: { id: s.contact.id, full_name: s.contact.full_name, title: s.contact.title, email: s.contact.email, linkedin_url: s.contact.linkedin_url, phone: s.contact.phone, bounced: s.contact.bounced, engagement_status: s.contact.engagement_status, persona: s.track.persona ?? null, replies: replies ?? 0 },
    track: (track ?? []).map((t) => ({ id: t.id, sequence_no: t.sequence_no, channel: t.channel, status: t.status, due_date: t.due_date, completed_at: t.completed_at, current: t.id === stepId })),
    previous: prev ? { sequence_no: prev.sequence_no, channel: prev.channel, subject: prev.subject, text: (prev.sent_body || prev.body || "").slice(0, 2000), sent_on: prev.completed_at?.slice(0, 10) ?? null } : null,
    account: { id: account!.id, name: account!.name, tier: account!.tier, job: campaign?.job ?? null, objective: campaign?.objective ?? null },
    week: (weekSteps ?? [])
      .map((w) => ({ id: w.id, date: (w.status === "done" ? w.completed_at?.slice(0, 10) : w.due_date) ?? "", name: nameOf.get(w.contact_id) ?? "", channel: w.channel, done: w.status === "done", current: w.id === stepId }))
      .sort((a, b) => a.date.localeCompare(b.date)),
  };
}
