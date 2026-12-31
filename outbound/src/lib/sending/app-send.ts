import { pausedAccountIds } from "@/lib/programs/service";
import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { todayIn } from "@/lib/calendar/dates";
import { ActionError } from "@/lib/campaigns/actions";
import { logActivity } from "@/lib/activity/log";
import { hasUnresolvedToken, resolveTokens, tokenContext } from "@/lib/copy-tokens";
import { getMessage, GoogleAuthError, sendDraft, senderFor } from "@/lib/google/gmail";
import { bodyText, stripQuoted } from "@/lib/responses/parse";
import { createGmailDraftForStep, markDone } from "@/lib/steps/execute";
import { needsEdit } from "@/lib/tasks/state";
import type { SessionUser } from "@/lib/auth/session";
import { loadSendingConfig } from "./config";
import { outreachInboxExists, verdictFrom } from "./guard";
import { pacedTimes, queueStatus, sendable, type QueueStatus } from "./queue-plan";
import { dayState, isCoreAddress } from "./rules";
import { coreSet, inboxesForUser, type Inbox } from "./usage";
import { postBulkFinished, postInboxCapped } from "@/lib/slack/posts";
import { noInboxMessage, restrictInboxes } from "@/lib/programs/pool";
import { poolRules } from "@/lib/programs/service";

/**
 * Sending from the app: one email on a click, and a queue of the day's ready emails that goes out paced.
 * Every email, from either path, goes through the same checks as a Gmail draft (daily limit, paused inboxes,
 * the company-domain rule, one person per email) and is recorded the same way as a send made in Gmail.
 * The 15 second undo lives in the page: nothing reaches this file until it has passed.
 */

const OPEN = ["upcoming", "due", "overdue"];
const LIVE = ["active", "responded", "meeting_booked"];
const TIER_RANK: Record<string, number> = { A: 0, B: 1, C: 2, D: 3 };

const isManager = (u: SessionUser) => u.role === "admin" || u.role === "manager";

function chunks<T>(a: T[], n = 100): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < a.length; i += n) out.push(a.slice(i, i + n));
  return out;
}

// ---------------------------------------------------------------------------------------------------
// One email, on a click
// ---------------------------------------------------------------------------------------------------

export type SendOpts = { mailboxId?: string | null; override?: boolean; /** The queue worker has already claimed this step. */ claimed?: boolean };

export async function sendStepFromApp(db: SupabaseClient, user: SessionUser, stepId: string, opts: SendOpts = {}) {
  const cfg = await loadSendingConfig(db);
  if (!cfg.appSend) throw new ActionError("Sending from the app is switched off. Use Send in Gmail.", 403);

  // Claim the step so a double click, or the queue and a click at once, can never send it twice.
  if (!opts.claimed) {
    const { data: claim, error } = await db.from("steps").update({ send_state: "sending", send_error: null }).eq("id", stepId).in("status", OPEN).is("deleted_at", null).or("send_state.is.null,send_state.eq.failed").select("id");
    if (error) throw new ActionError(error.message, 500);
    if (!claim?.length) throw new ActionError("This email is already queued or being sent, or it is closed.", 409);
  }
  const release = async () => {
    if (!opts.claimed) await db.from("steps").update({ send_state: null }).eq("id", stepId);
  };

  try {
    // The draft carries the latest copy and runs every check. If anything says no, nothing has gone out.
    const draft = await createGmailDraftForStep(db, user, stepId, { mailboxId: opts.mailboxId, override: opts.override });
    const sender = await senderFor(db, draft.assigneeId, { mailboxId: draft.mailboxId });
    let token: string;
    try {
      token = await sender.token();
    } catch (e) {
      throw new ActionError((e as GoogleAuthError).message, 409);
    }

    let sent: { id: string; threadId: string };
    try {
      sent = await sendDraft(token, draft.draftId);
    } catch (e) {
      throw new ActionError(`Gmail did not send it: ${(e as Error).message.slice(0, 200)}`, 502);
    }

    // The email is out. From here on, never fail the click: record what we can and let Gmail detection catch the rest.
    await db.from("steps").update({ gmail_draft_id: null, gmail_message_id: sent.id, gmail_thread_id: sent.threadId, send_state: null, send_error: null, send_after: null }).eq("id", stepId);
    let sentBody: string | null = null;
    let sentAt: string | null = null;
    try {
      const m = await getMessage(token, sent.id);
      sentBody = stripQuoted(bodyText(m?.payload)) || null;
      sentAt = m?.internalDate ? new Date(Number(m.internalDate)).toISOString() : null;
    } catch {
      // The text is only for the history panel.
    }
    let started = 0;
    let warning: string | undefined;
    try {
      started = (await markDone(db, user, stepId, { sentBody, sentAt, sentFrom: draft.from, note: opts.claimed ? "Sent from the app (queue)" : "Sent from the app" })).started;
    } catch (e) {
      // Already closed means Gmail detection got there first. Anything else is worth a line in the log.
      if (!(e instanceof ActionError && /already closed/i.test(e.message))) {
        console.error("send recorded late:", stepId, (e as Error).message);
        warning = "Sent. It could not be marked done just now, so it will be marked within 15 minutes.";
      }
    }
    await logActivity(db, { entityType: "step", entityId: stepId, action: "sent_from_app", actorId: user.id, after: { from: draft.from, mailboxId: draft.mailboxId, queue: !!opts.claimed, messageId: sent.id } });
    await tellIfFull(db, draft.assigneeId, draft.from);
    return { sent: true as const, from: draft.from, started, ...(warning ? { warning } : {}) };
  } catch (e) {
    await release();
    throw e;
  }
}

/** After a send: if that inbox has now used its whole day, tell Slack once. Never blocks or fails a send. */
export async function tellIfFull(db: SupabaseClient, assigneeId: string, from: string) {
  try {
    const { inboxes } = await inboxesForUser(db, assigneeId);
    const box = inboxes.find((i) => i.email.toLowerCase() === from.toLowerCase());
    if (box && box.max > 0 && box.sent >= box.max) await postInboxCapped(db, { mailboxId: box.mailboxId, email: box.email, sent: box.sent, max: box.max });
  } catch (e) {
    console.error("cap alert failed:", e instanceof Error ? e.message : e);
  }
}

/**
 * A bulk send is all the emails queued in one click, which share one queued time. When none of them is waiting or being
 * sent any more, tell the person who queued it, once, with how it went.
 */
export async function tellIfBatchDone(db: SupabaseClient, userId: string, queuedAt: string) {
  const { data: rows } = await db.from("steps").select("id, status, send_state").eq("send_queued_by", userId).eq("send_queued_at", queuedAt);
  const all = rows ?? [];
  if (!all.length || all.some((r) => r.send_state === "queued" || r.send_state === "sending")) return { done: false };
  const sent = all.filter((r) => r.status === "done").length;
  const failed = all.filter((r) => r.send_state === "failed").length;
  const cancelled = all.length - sent - failed;
  await postBulkFinished(db, { userId, batchKey: queuedAt, sent, failed, cancelled });
  return { done: true, sent, failed, cancelled };
}

// ---------------------------------------------------------------------------------------------------
// The queue: everything ready to go today, with a verdict on each
// ---------------------------------------------------------------------------------------------------

export type RowStatus = QueueStatus | "queued" | "sending";

export type QueueRow = {
  stepId: string;
  accountId: string;
  accountName: string;
  tier: string | null;
  contactName: string;
  contactTitle: string | null;
  to: string;
  subject: string;
  body: string;
  dueDate: string;
  overdue: boolean;
  assignee: string;
  assigneeId: string;
  from: string;
  fromMailboxId: string | null;
  writesAs: string | null;
  status: RowStatus;
  reason: string | null;
  firstTouch: boolean;
  sendAfter: string | null;
  /** Why the last try did not go out. */
  error: string | null;
};

export type QueueInbox = { email: string; writesAs: string | null; sent: number; max: number; warn: number; paused: boolean; queued: number; planned: number };

export type QueueData = {
  rows: QueueRow[];
  inboxes: QueueInbox[];
  /** Ready-looking emails that cannot go yet because the copy needs a fix. */
  needsEdit: number;
  settings: { appSend: boolean; bulkMax: number; paceSeconds: number };
  day: string;
  scope: "mine" | "team";
  canTeam: boolean;
};

/**
 * The day's emails that are ready: due today or earlier, copy complete, campaign live, contact reachable.
 * Capacity is counted down row by row, so the screen shows which ones fit in each inbox today.
 */
export async function loadSendQueue(db: SupabaseClient, user: SessionUser, scope: "mine" | "team"): Promise<QueueData> {
  const cfg = await loadSendingConfig(db);
  const day = todayIn("Asia/Kolkata");
  const canTeam = isManager(user);
  const team = scope === "team" && canTeam;

  let q = db.from("steps")
    .select("id, due_date, channel, subject, body, call_script, sequence_no, assignee_id, track_id, campaign_id, contact_id, send_from_mailbox_id, send_state, send_after, send_error")
    .eq("channel", "email").in("status", OPEN).is("deleted_at", null).not("due_date", "is", null).lte("due_date", day).not("assignee_id", "is", null);
  if (!team) q = q.eq("assignee_id", user.id!);
  const { data: raw } = await q;
  const steps = raw ?? [];

  const campIds = [...new Set(steps.map((s) => s.campaign_id as string))];
  const trackIds = [...new Set(steps.map((s) => s.track_id as string))];
  const contactIds = [...new Set(steps.map((s) => s.contact_id as string))];
  const assigneeIds = [...new Set(steps.map((s) => s.assignee_id as string))];

  const [camps, tracks, contacts, doneRows, respRows, { data: people }] = await Promise.all([
    Promise.all(chunks(campIds).map((c) => db.from("campaigns").select("id, account_id, status").in("id", c))).then((r) => r.flatMap((x) => x.data ?? [])),
    Promise.all(chunks(trackIds).map((c) => db.from("contact_tracks").select("id, status").in("id", c))).then((r) => r.flatMap((x) => x.data ?? [])),
    Promise.all(chunks(contactIds).map((c) => db.from("contacts").select("id, full_name, title, email, linkedin_url, bounced, do_not_contact, exclude").in("id", c))).then((r) => r.flatMap((x) => x.data ?? [])),
    Promise.all(chunks(contactIds).map((c) => db.from("steps").select("contact_id, sent_from, completed_at").in("contact_id", c).eq("channel", "email").eq("status", "done").order("completed_at", { ascending: false }))).then((r) => r.flatMap((x) => x.data ?? [])),
    Promise.all(chunks(contactIds).map((c) => db.from("responses").select("contact_id").in("contact_id", c))).then((r) => r.flatMap((x) => x.data ?? [])),
    assigneeIds.length ? db.from("users").select("id, name").in("id", assigneeIds) : Promise.resolve({ data: [] as Array<{ id: string; name: string }> }),
  ]);
  const paused = await pausedAccountIds(db);
  if (paused.size) {
    const pausedCamps = new Set(camps.filter((c) => paused.has(c.account_id as string)).map((c) => c.id as string));
    for (let i = steps.length - 1; i >= 0; i--) if (pausedCamps.has(steps[i].campaign_id as string)) steps.splice(i, 1);
  }
  const accountIds = [...new Set(camps.map((c) => c.account_id as string))];
  const accounts = await Promise.all(chunks(accountIds).map((c) => db.from("accounts").select("id, name, tier, program_id").in("id", c))).then((r) => r.flatMap((x) => x.data ?? []));

  const campOf = new Map(camps.map((c) => [c.id as string, c]));
  const trackOf = new Map(tracks.map((t) => [t.id as string, t]));
  const contactOf = new Map(contacts.map((c) => [c.id as string, c]));
  const accountOf = new Map(accounts.map((a) => [a.id as string, a]));
  const nameOf = new Map((people ?? []).map((p) => [p.id as string, p.name as string]));
  const contacted = new Set<string>([...doneRows.map((d) => d.contact_id as string), ...respRows.map((r) => r.contact_id as string)]);
  const lastFrom = new Map<string, string>();
  for (const d of doneRows) if (d.sent_from && !lastFrom.has(d.contact_id as string)) lastFrom.set(d.contact_id as string, d.sent_from as string);

  const poolOf = await poolRules(db, accounts.map((a) => a.program_id as string).filter(Boolean)).catch(() => new Map());
  const inboxesBy = new Map<string, { inboxes: Inbox[]; cfg: typeof cfg }>();
  await Promise.all(assigneeIds.map(async (id) => inboxesBy.set(id, await inboxesForUser(db, id))));
  const coreEmails = await coreSet(db, cfg);
  const outreachExists = await outreachInboxExists(db, (e) => isCoreAddress(e, coreEmails));

  // Reserved capacity first (mail already waiting), then the rest in a sensible order.
  type Cand = (typeof steps)[number];
  const order = (a: Cand, b: Cand) => {
    const ca = campOf.get(a.campaign_id as string);
    const cb = campOf.get(b.campaign_id as string);
    const ta = TIER_RANK[accountOf.get(ca?.account_id as string)?.tier ?? ""] ?? 9;
    const tb = TIER_RANK[accountOf.get(cb?.account_id as string)?.tier ?? ""] ?? 9;
    return String(a.due_date).localeCompare(String(b.due_date)) || ta - tb || (accountOf.get(ca?.account_id as string)?.name ?? "").localeCompare(accountOf.get(cb?.account_id as string)?.name ?? "");
  };
  const reserved = steps.filter((s) => s.send_state === "queued" || s.send_state === "sending").sort(order);
  const open = steps.filter((s) => !(s.send_state === "queued" || s.send_state === "sending")).sort(order);

  const used = new Map<string, number>();
  const rows: QueueRow[] = [];
  const seen = new Map<string, QueueInbox>();
  let editCount = 0;

  for (const s of [...reserved, ...open]) {
    const camp = campOf.get(s.campaign_id as string);
    const track = trackOf.get(s.track_id as string);
    const contact = contactOf.get(s.contact_id as string);
    const account = camp ? accountOf.get(camp.account_id as string) : undefined;
    if (!camp || !LIVE.includes(camp.status as string) || track?.status !== "active" || !contact || !account) continue;
    if (contact.do_not_contact || contact.exclude) continue;
    if (needsEdit(s, contact, account.name as string)) {
      editCount++;
      continue;
    }
    const ib = inboxesBy.get(s.assignee_id as string);
    if (!ib) continue;
    const facts = { id: s.id as string, contactId: s.contact_id as string, assigneeId: s.assignee_id as string, sendFromMailboxId: (s.send_from_mailbox_id as string | null) ?? null, gmailThreadId: null };
    // Count down what is left in each inbox as rows are placed, so "fits today" is honest.
    const rule = account.program_id ? poolOf.get(account.program_id as string) ?? null : null;
    const mine = restrictInboxes(ib.inboxes, rule);
    if (rule && !mine.length) {
      if (s.assignee_id !== user.id) continue; // Someone else's own Gmail is theirs to send.
      // The program sends only from its pool and this person has none of it. Show it, blocked, with the reason.
      const waiting = s.send_state === "queued" || s.send_state === "sending";
      const assignee = nameOf.get(s.assignee_id as string) ?? "Teammate";
      const ctx = tokenContext(contact, account.name as string, assignee);
      rows.push({
        stepId: s.id as string, accountId: account.id as string, accountName: account.name as string, tier: (account.tier as string | null) ?? null,
        contactName: contact.full_name as string, contactTitle: (contact.title as string | null) ?? null, to: contact.email as string,
        subject: resolveTokens((s.subject as string) ?? "", ctx), body: resolveTokens((s.body as string) ?? "", ctx), dueDate: s.due_date as string, overdue: (s.due_date as string) < day,
        assignee, assigneeId: s.assignee_id as string, from: "No pool inbox", fromMailboxId: null, writesAs: null,
        status: waiting ? (s.send_state as "queued" | "sending") : "blocked", reason: waiting ? null : noInboxMessage(rule), firstTouch: !contacted.has(s.contact_id as string),
        sendAfter: (s.send_after as string | null) ?? null, error: (s.send_error as string | null) ?? null,
      });
      continue;
    }
    const adjusted = mine.map((i) => {
      const sent = i.sent + (used.get(i.email.toLowerCase()) ?? 0);
      return { ...i, sent, left: Math.max(0, i.max - sent), state: dayState(sent, i.warn, i.max) };
    });
    const v = verdictFrom({ user, step: facts, inboxes: adjusted, cfg: ib.cfg, firstTouch: !contacted.has(s.contact_id as string), lastSentFrom: lastFrom.get(s.contact_id as string) ?? null, outreachExists });
    // Someone else's own Gmail is theirs to send. Managers see the shared inboxes they can run.
    if (s.assignee_id !== user.id && !v.inbox.mailboxId) continue;

    const waiting = s.send_state === "queued" || s.send_state === "sending";
    const verdict = queueStatus(v);
    const key = v.inbox.email.toLowerCase();
    const status: RowStatus = waiting ? (s.send_state as "queued" | "sending") : verdict.status;
    if (waiting || sendable(verdict.status)) used.set(key, (used.get(key) ?? 0) + 1);

    const assignee = nameOf.get(s.assignee_id as string) ?? "Teammate";
    const writer = v.inbox.writesAs ?? assignee;
    const ctx = tokenContext(contact, account.name as string, writer);
    const subject = resolveTokens((s.subject as string) ?? "", ctx);
    const body = resolveTokens((s.body as string) ?? "", ctx);
    if (hasUnresolvedToken(`${subject}\n${body}`)) {
      editCount++;
      continue;
    }
    rows.push({
      stepId: s.id as string, accountId: account.id as string, accountName: account.name as string, tier: (account.tier as string | null) ?? null,
      contactName: contact.full_name as string, contactTitle: (contact.title as string | null) ?? null, to: contact.email as string,
      subject, body, dueDate: s.due_date as string, overdue: (s.due_date as string) < day,
      assignee, assigneeId: s.assignee_id as string, from: v.inbox.email, fromMailboxId: v.inbox.mailboxId, writesAs: v.inbox.writesAs,
      status, reason: waiting ? null : verdict.reason, firstTouch: v.firstTouch,
      sendAfter: (s.send_after as string | null) ?? null, error: (s.send_error as string | null) ?? null,
    });
    const box = seen.get(key) ?? { email: v.inbox.email, writesAs: v.inbox.writesAs, sent: ib.inboxes.find((i) => i.email.toLowerCase() === key)?.sent ?? 0, max: v.inbox.max, warn: v.inbox.warn, paused: v.inbox.paused, queued: 0, planned: 0 };
    if (waiting) box.queued++;
    else if (sendable(verdict.status)) box.planned++;
    seen.set(key, box);
  }

  return {
    rows,
    inboxes: [...seen.values()].sort((a, b) => a.email.localeCompare(b.email)),
    needsEdit: editCount,
    settings: { appSend: cfg.appSend, bulkMax: cfg.bulkMax, paceSeconds: cfg.paceSeconds },
    day,
    scope: team ? "team" : "mine",
    canTeam,
  };
}

// ---------------------------------------------------------------------------------------------------
// Bulk send: line the ticked emails up, spaced by inbox. The worker below sends them.
// ---------------------------------------------------------------------------------------------------

export async function enqueueBulk(db: SupabaseClient, user: SessionUser, stepIds: string[]) {
  const cfg = await loadSendingConfig(db);
  if (!cfg.appSend) throw new ActionError("Sending from the app is switched off. Use Send in Gmail.", 403);
  const ids = [...new Set(stepIds.map(String))];
  if (!ids.length) throw new ActionError("Pick at least one email");
  if (ids.length > cfg.bulkMax) throw new ActionError(`One bulk send holds up to ${cfg.bulkMax} emails. Untick some, or ask an admin to raise the limit in Settings.`);

  // The verdicts are worked out again now, so nothing goes in on a stale screen.
  const data = await loadSendQueue(db, user, isManager(user) ? "team" : "mine");
  const byId = new Map(data.rows.map((r) => [r.stepId, r]));
  const accepted: QueueRow[] = [];
  const skipped: Array<{ stepId: string; reason: string }> = [];
  for (const id of ids) {
    const r = byId.get(id);
    if (!r) skipped.push({ stepId: id, reason: "It is no longer in the queue" });
    else if (r.status === "queued" || r.status === "sending") skipped.push({ stepId: id, reason: "Already queued" });
    else if (!sendable(r.status)) skipped.push({ stepId: id, reason: r.reason ?? "It cannot go out right now" });
    else accepted.push(r);
  }

  const now = new Date();
  const lastQueued = new Map<string, Date>();
  for (const r of data.rows) if (r.status === "queued" && r.sendAfter) {
    const t = new Date(r.sendAfter);
    const k = r.from.toLowerCase();
    if (!lastQueued.has(k) || t > lastQueued.get(k)!) lastQueued.set(k, t);
  }
  const byInbox = new Map<string, QueueRow[]>();
  for (const r of accepted) byInbox.set(r.from.toLowerCase(), [...(byInbox.get(r.from.toLowerCase()) ?? []), r]);

  const queued: Array<{ stepId: string; at: string }> = [];
  for (const [inbox, list] of byInbox) {
    const times = pacedTimes({ now, paceSeconds: cfg.paceSeconds, count: list.length, lastQueuedAt: lastQueued.get(inbox) ?? null });
    for (let i = 0; i < list.length; i++) {
      const { data: got } = await db.from("steps").update({ send_state: "queued", send_queued_by: user.id, send_queued_at: now.toISOString(), send_after: times[i].toISOString(), send_error: null })
        .eq("id", list[i].stepId).in("status", OPEN).or("send_state.is.null,send_state.eq.failed").select("id");
      if (got?.length) queued.push({ stepId: list[i].stepId, at: times[i].toISOString() });
      else skipped.push({ stepId: list[i].stepId, reason: "It changed while queueing" });
    }
  }
  if (queued.length) await logActivity(db, { entityType: "user", entityId: user.id!, action: "bulk_send_queued", actorId: user.id, after: { count: queued.length, skipped: skipped.length, steps: queued.map((q) => q.stepId) } });
  const times = queued.map((q) => q.at).sort();
  return { queued: queued.length, skipped, firstAt: times[0] ?? null, lastAt: times[times.length - 1] ?? null };
}

/** Takes emails back out of the queue before they go. Those already sending cannot be stopped. */
export async function cancelQueued(db: SupabaseClient, user: SessionUser, stepIds?: string[]) {
  let q = db.from("steps").update({ send_state: null, send_after: null, send_error: null }).eq("send_state", "queued");
  if (!isManager(user)) q = q.eq("send_queued_by", user.id!);
  else if (!stepIds?.length) q = q.eq("send_queued_by", user.id!);
  if (stepIds?.length) q = q.in("id", stepIds);
  const { data, error } = await q.select("id");
  if (error) throw new ActionError(error.message, 500);
  if (data?.length) await logActivity(db, { entityType: "user", entityId: user.id!, action: "bulk_send_cancelled", actorId: user.id, after: { count: data.length } });
  return { cancelled: data?.length ?? 0 };
}

// ---------------------------------------------------------------------------------------------------
// The worker: runs every minute, sends what is due
// ---------------------------------------------------------------------------------------------------

export async function processDueSends(db: SupabaseClient, now: Date = new Date(), budgetMs = 240_000) {
  const started = Date.now();
  // A send that died halfway is flagged for a person to look at, never retried blind (the email may have gone out).
  await db.from("steps").update({ send_state: "failed", send_error: "This one stopped part way. Check Gmail's Sent folder before sending it again." }).eq("send_state", "sending").lt("updated_at", new Date(now.getTime() - 10 * 60_000).toISOString());

  const { data: due } = await db.from("steps").select("id, send_queued_by, send_queued_at").eq("send_state", "queued").lte("send_after", now.toISOString()).order("send_after").limit(25);
  let sent = 0;
  let failed = 0;
  const touched = new Map<string, { userId: string; queuedAt: string }>();
  const actors = new Map<string, SessionUser | null>();
  for (const s of due ?? []) {
    if (Date.now() - started > budgetMs) break;
    const { data: claim } = await db.from("steps").update({ send_state: "sending" }).eq("id", s.id).eq("send_state", "queued").select("id");
    if (!claim?.length) continue;
    if (s.send_queued_by && s.send_queued_at) touched.set(`${s.send_queued_by}|${s.send_queued_at}`, { userId: s.send_queued_by as string, queuedAt: s.send_queued_at as string });
    try {
      const by = s.send_queued_by as string | null;
      if (by && !actors.has(by)) {
        const { data: u } = await db.from("users").select("id, email, name, role, active, avatar_url").eq("id", by).maybeSingle();
        actors.set(by, u?.active ? { authUserId: "", id: u.id as string, email: u.email as string, name: u.name as string, role: u.role as SessionUser["role"], avatarUrl: (u.avatar_url as string | null) ?? null } : null);
      }
      const actor = by ? actors.get(by) : null;
      if (!actor) throw new ActionError("The person who queued this is no longer active");
      await sendStepFromApp(db, actor, s.id as string, { claimed: true });
      sent++;
    } catch (e) {
      failed++;
      const msg = e instanceof ActionError || e instanceof GoogleAuthError ? e.message : "Something went wrong sending this one";
      if (!(e instanceof ActionError)) console.error("queued send failed:", s.id, e);
      await db.from("steps").update({ send_state: "failed", send_error: msg.slice(0, 300), send_after: null }).eq("id", s.id);
    }
  }
  for (const t of touched.values()) await tellIfBatchDone(db, t.userId, t.queuedAt).catch((e) => console.error("batch alert failed:", e instanceof Error ? e.message : e));
  return { due: due?.length ?? 0, sent, failed };
}
