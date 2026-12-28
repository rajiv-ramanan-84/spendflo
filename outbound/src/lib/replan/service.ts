import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { SessionUser } from "@/lib/auth/session";
import { ActionError } from "@/lib/campaigns/actions";
import { logActivity } from "@/lib/activity/log";
import { todayIn, type IsoDate } from "@/lib/calendar/dates";
import { loadPlanningContext, loadScheduledTouches } from "@/lib/campaigns/context";
import { weekStart, type Touch } from "@/lib/caps/schedule";
import { markResumed, getProgram, isManager } from "@/lib/programs/service";
import { describePlan, planRedate, undoPlan, UNDO_HOURS, type ReplanPlan, type RStep, type SkipReason, type StartRule, type UndoRow } from "./redate";

const OPEN = ["upcoming", "due", "overdue"];
const LIVE = ["active", "responded", "meeting_booked"];
const NOT_A_REPLY = ["auto_reply", "bounce"];

export type ReplanScope = "account" | "person" | "program";
export type ReplanTarget = { scope: ReplanScope; id: string };

const chunk = <T,>(a: T[], n = 150) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));
async function inChunks<T>(ids: string[], run: (c: string[]) => PromiseLike<{ data: T[] | null; error?: { message: string } | null }>): Promise<T[]> {
  const out: T[] = [];
  for (const c of chunk(ids)) {
    const r = await run(c);
    if (r.error) throw new Error(r.error.message);
    out.push(...(r.data ?? []));
  }
  return out;
}

type Loaded = { label: string; programId: string | null; steps: RStep[]; skip: Map<string, SkipReason>; scopeStepIds: Set<string>; owners: Map<string, string | null> };

/** Everything the engine needs for one request, with the right to ask checked first. */
async function load(db: SupabaseClient, user: SessionUser, t: ReplanTarget): Promise<Loaded> {
  let accountIds: string[] = [];
  let contactFilter: string | null = null;
  let label = "";
  let programId: string | null = null;

  if (t.scope === "program") {
    if (!isManager(user)) throw new ActionError("Only managers and admins can re-plan a whole program", 403);
    const p = await getProgram(db, t.id);
    label = p.name; programId = p.id;
    for (let from = 0; ; from += 1000) {
      const { data } = await db.from("accounts").select("id").eq("program_id", t.id).is("deleted_at", null).eq("archived", false).range(from, from + 999);
      accountIds.push(...(data ?? []).map((a) => a.id as string));
      if (!data || data.length < 1000) break;
    }
  } else if (t.scope === "account") {
    const { data: a } = await db.from("accounts").select("id, name, owner_id, program_id").eq("id", t.id).is("deleted_at", null).maybeSingle();
    if (!a) throw new ActionError("Account not found", 404);
    if (!isManager(user) && a.owner_id !== user.id) throw new ActionError("You can re-plan your own accounts. Ask the account owner or a manager.", 403);
    accountIds = [a.id as string]; label = a.name as string; programId = (a.program_id as string | null) ?? null;
  } else {
    const { data: c } = await db.from("contacts").select("id, full_name, account_id").eq("id", t.id).maybeSingle();
    if (!c) throw new ActionError("Person not found", 404);
    const { data: a } = await db.from("accounts").select("id, name, owner_id, program_id").eq("id", c.account_id).maybeSingle();
    if (!a) throw new ActionError("Account not found", 404);
    if (!isManager(user) && a.owner_id !== user.id) throw new ActionError("You can re-plan people on your own accounts. Ask the account owner or a manager.", 403);
    accountIds = [a.id as string]; contactFilter = c.id as string; label = `${c.full_name} at ${a.name}`; programId = (a.program_id as string | null) ?? null;
  }

  const camps = await inChunks<{ id: string; account_id: string; owner_id: string }>(accountIds, (c) => db.from("campaigns").select("id, account_id, owner_id").in("account_id", c).in("status", LIVE).is("deleted_at", null));
  const ownerOfCamp = new Map(camps.map((c) => [c.id, c.owner_id]));
  const accountOfCamp = new Map(camps.map((c) => [c.id, c.account_id]));
  const stepRows = await inChunks<{ id: string; campaign_id: string; track_id: string; contact_id: string; assignee_id: string | null; channel: string; sequence_no: number; due_date: string | null; send_state: string | null; subject: string | null; body: string | null }>(
    camps.map((c) => c.id),
    (c) => { let q = db.from("steps").select("id, campaign_id, track_id, contact_id, assignee_id, channel, sequence_no, due_date, send_state, subject, body").in("campaign_id", c).in("status", OPEN).is("deleted_at", null); if (contactFilter) q = q.eq("contact_id", contactFilter); return q; },
  );

  const contactIds = [...new Set(stepRows.map((s) => s.contact_id))];
  const trackIds = [...new Set(stepRows.map((s) => s.track_id))];
  const [contacts, tracks, replies] = await Promise.all([
    inChunks<{ id: string; country: string | null; do_not_contact: boolean; exclude: boolean }>(contactIds, (c) => db.from("contacts").select("id, country, do_not_contact, exclude").in("id", c)),
    inChunks<{ id: string; status: string }>(trackIds, (c) => db.from("contact_tracks").select("id, status").in("id", c)),
    inChunks<{ contact_id: string }>(contactIds, (c) => db.from("responses").select("contact_id").in("contact_id", c).in("state", ["pending", "confirmed"]).not("classification", "in", `(${NOT_A_REPLY.join(",")})`)),
  ]);
  const contactOf = new Map(contacts.map((c) => [c.id, c]));
  const skip = new Map<string, SkipReason>();
  for (const c of contacts) if (c.do_not_contact || c.exclude) skip.set(c.id, "dnc");
  for (const r of replies) if (!skip.has(r.contact_id)) skip.set(r.contact_id, "replied");
  const trackStatus = new Map(tracks.map((x) => [x.id, x.status]));
  for (const s of stepRows) {
    const ts = trackStatus.get(s.track_id);
    if (skip.has(s.contact_id)) continue;
    if (ts === "replied" || ts === "meeting") skip.set(s.contact_id, "replied");
    else if (ts === "paused" || ts === "stopped") skip.set(s.contact_id, "paused_track");
  }

  const steps: RStep[] = stepRows.map((s) => ({
    id: s.id, campaignId: s.campaign_id, trackId: s.track_id, contactId: s.contact_id,
    accountId: accountOfCamp.get(s.campaign_id) ?? "", assigneeId: s.assignee_id ?? ownerOfCamp.get(s.campaign_id) ?? "",
    channel: s.channel, sequenceNo: s.sequence_no, dueDate: s.due_date, sendState: s.send_state,
    country: contactOf.get(s.contact_id)?.country ?? null, text: `${s.subject ?? ""}\n${s.body ?? ""}`,
  }));
  return { label, programId, steps, skip, scopeStepIds: new Set(steps.map((s) => s.id)), owners: new Map() };
}

async function buildPlan(db: SupabaseClient, user: SessionUser, t: ReplanTarget, start: StartRule, opts: { allowEarlier?: boolean } = {}) {
  const l = await load(db, user, t);
  const p = await loadPlanningContext(db);
  const wk = weekStart(p.today);
  const [scheduled, { data: doneRows }] = await Promise.all([
    loadScheduledTouches(db, wk),
    db.from("steps").select("id, campaign_id, contact_id, assignee_id, completed_by, channel, completed_at").eq("status", "done").gte("completed_at", `${wk}T00:00:00`),
  ]);
  const campIds = [...new Set((doneRows ?? []).map((d) => d.campaign_id as string))];
  const accountOf = new Map<string, string>();
  for (const c of chunk(campIds)) for (const r of (await db.from("campaigns").select("id, account_id").in("id", c)).data ?? []) accountOf.set(r.id as string, r.account_id as string);
  const done: Touch[] = (doneRows ?? []).map((d) => ({ key: d.id as string, date: (d.completed_at as string).slice(0, 10), contactId: d.contact_id as string, accountId: accountOf.get(d.campaign_id as string) ?? "", assigneeId: ((d.assignee_id ?? d.completed_by) as string | null) ?? "", channel: d.channel as string }));
  // What is already booked, minus the steps this request is about to move.
  const existing = [...scheduled.filter((x) => !l.scopeStepIds.has(x.key)), ...done];
  const plan = planRedate({ steps: l.steps, skip: l.skip, start, today: p.today, allowEarlier: opts.allowEarlier, existing, caps: p.caps, ctx: p.ctx, scope: t.scope });
  return { plan, label: l.label, programId: l.programId, today: p.today };
}

export type Preview = { plan: ReplanPlan; label: string; text: string; startDate: IsoDate };

/** The dry run. Nothing is changed. */
export async function previewReplan(db: SupabaseClient, user: SessionUser, t: ReplanTarget, start: StartRule, opts: { allowEarlier?: boolean } = {}): Promise<Preview> {
  const r = await buildPlan(db, user, t, start, opts);
  return { plan: r.plan, label: r.label, text: describePlan(r.plan, `Replan ${r.label}`), startDate: r.plan.startDate };
}

async function updateGrouped(db: SupabaseClient, groups: Map<string, { ids: string[]; patch: Record<string, unknown> }>) {
  const jobs = [...groups.values()].flatMap((g) => chunk(g.ids, 100).map((ids) => ({ ids, patch: g.patch })));
  for (let i = 0; i < jobs.length; i += 8) {
    const results = await Promise.all(jobs.slice(i, i + 8).map((j) => db.from("steps").update(j.patch).in("id", j.ids).in("status", OPEN)));
    for (const r of results) if (r.error) throw new ActionError(`Could not save the new dates: ${r.error.message}`, 500);
  }
}

/** Runs the replan. The old dates are saved first so it can be undone for 24 hours. */
export async function applyReplan(db: SupabaseClient, user: SessionUser, t: ReplanTarget, start: StartRule, opts: { requestText?: string | null; confirmLarge?: boolean; allowEarlier?: boolean; kind?: "redate" | "resume"; /** Steps the person saw in the preview. If the picture has moved a lot since, stop and ask again. */ expectSteps?: number } = {}) {
  const r = await buildPlan(db, user, t, start, { allowEarlier: opts.allowEarlier });
  const { plan } = r;
  if (!plan.ok) throw new ActionError(plan.errors[0] ?? "Nothing to change", 422, { code: "nothing_to_move" });
  if (opts.expectSteps !== undefined && Math.abs(plan.summary.steps - opts.expectSteps) > Math.max(5, Math.round(opts.expectSteps * 0.1))) {
    throw new ActionError(`Things have changed since the preview: it showed ${opts.expectSteps} steps and now it would move ${plan.summary.steps}. Nothing was changed. Ask again for a fresh preview.`, 409, { code: "plan_changed" });
  }
  if (plan.needsSecondConfirm && !opts.confirmLarge) {
    throw new ActionError(`This changes ${plan.summary.steps} steps${t.scope === "program" ? " across a whole program" : ""}. Confirm to go ahead.`, 409, { code: "needs_confirm", steps: plan.summary.steps });
  }

  const ids = plan.moves.map((m) => m.stepId);
  const before = new Map<string, { id: string; due_date: string | null; scheduled_date: string | null; status: string; moved_from_date: string | null; moved_reason: string | null }>();
  for (const c of chunk(ids)) for (const row of (await db.from("steps").select("id, due_date, scheduled_date, status, moved_from_date, moved_reason").in("id", c)).data ?? []) before.set(row.id as string, row as never);
  const snapshot: UndoRow[] = plan.moves.map((m) => { const b = before.get(m.stepId)!; return { id: m.stepId, due_date: b.due_date, scheduled_date: b.scheduled_date, status: b.status, moved_from_date: b.moved_from_date, moved_reason: b.moved_reason, appliedDate: m.to }; });

  const { data: run, error: runErr } = await db.from("replan_runs").insert({
    scope: t.scope, scope_id: t.id, program_id: r.programId, kind: opts.kind ?? "redate", request_text: opts.requestText?.slice(0, 500) ?? null,
    start_date: plan.startDate, step_count: plan.moves.length, snapshot, created_by: user.id, expires_at: new Date(Date.now() + UNDO_HOURS * 3600_000).toISOString(),
  }).select("id, expires_at").single();
  if (runErr || !run) throw new ActionError(`Could not save the undo record, so nothing was changed: ${runErr?.message}`, 500);

  const reason = `Replanned from ${plan.startDate} by ${user.name.split(" ")[0]}`;
  const groups = new Map<string, { ids: string[]; patch: Record<string, unknown> }>();
  for (const m of plan.moves) {
    const k = `${m.from}>${m.to}`;
    const g = groups.get(k) ?? { ids: [], patch: { due_date: m.to, scheduled_date: m.to, moved_from_date: m.from, moved_reason: reason, status: m.to <= r.today ? "due" : "upcoming" } };
    g.ids.push(m.stepId);
    groups.set(k, g);
  }
  try {
    await updateGrouped(db, groups);
  } catch (e) {
    // Put back what was changed so a half-applied replan never stays.
    await undoReplanRun(db, user, run.id as string).catch(() => null);
    throw e;
  }
  const pulled = plan.moves.filter((m) => m.pullFromQueue).map((m) => m.stepId);
  for (const c of chunk(pulled, 100)) await db.from("steps").update({ send_state: null, send_after: null, send_queued_by: null, send_queued_at: null }).in("id", c).eq("send_state", "queued");

  await logActivity(db, { entityType: t.scope === "program" ? "program" : t.scope === "account" ? "account" : "contact", entityId: t.id, action: opts.kind === "resume" ? "program_resumed_replan" : "replanned", actorId: user.id, after: { runId: run.id, from: plan.startDate, steps: plan.summary.steps, accounts: plan.summary.accounts, request: opts.requestText ?? null, pulledFromQueue: pulled.length } });
  return { runId: run.id as string, undoUntil: run.expires_at as string, summary: plan.summary, warnings: plan.warnings, label: r.label };
}

/** Puts back what is still as the replan left it. Anything done, closed or moved again since stays put. */
export async function undoReplanRun(db: SupabaseClient, user: SessionUser, runId: string) {
  const { data: run } = await db.from("replan_runs").select("id, scope, scope_id, snapshot, created_by, expires_at, undone_at").eq("id", runId).maybeSingle();
  if (!run) throw new ActionError("That replan was not found", 404);
  if (run.undone_at) throw new ActionError("This replan was already undone");
  if (Date.parse(run.expires_at as string) < Date.now()) throw new ActionError(`The ${UNDO_HOURS} hour undo window has passed`);
  if (!isManager(user) && run.created_by !== user.id) throw new ActionError("Only the person who ran it, or a manager, can undo it", 403);
  const snapshot = run.snapshot as UndoRow[];
  const cur: Array<{ id: string; due_date: string | null; status: string }> = [];
  for (const c of chunk(snapshot.map((s) => s.id))) cur.push(...(((await db.from("steps").select("id, due_date, status").in("id", c)).data ?? []) as never[]));
  const { restore, skipped } = undoPlan(snapshot, cur);
  const groups = new Map<string, { ids: string[]; patch: Record<string, unknown> }>();
  for (const s of restore) {
    const k = JSON.stringify([s.due_date, s.scheduled_date, s.status, s.moved_from_date, s.moved_reason]);
    const g = groups.get(k) ?? { ids: [], patch: { due_date: s.due_date, scheduled_date: s.scheduled_date, status: s.status, moved_from_date: s.moved_from_date, moved_reason: s.moved_reason } };
    g.ids.push(s.id);
    groups.set(k, g);
  }
  await updateGrouped(db, groups);
  await db.from("replan_runs").update({ undone_at: new Date().toISOString(), undone_by: user.id }).eq("id", runId);
  await logActivity(db, { entityType: String(run.scope), entityId: run.scope_id as string, action: "replan_undone", actorId: user.id, after: { runId, restored: restore.length, skipped: skipped.length } });
  return { restored: restore.length, skipped: skipped.length, skippedWhy: skipped.reduce<Record<string, number>>((a, s) => ({ ...a, [s.why]: (a[s.why] ?? 0) + 1 }), {}) };
}

/** The most recent undoable replan for a target, if any. */
export async function latestUndoable(db: SupabaseClient, t: ReplanTarget) {
  const { data } = await db.from("replan_runs").select("id, step_count, start_date, created_at, expires_at, request_text").eq("scope", t.scope).eq("scope_id", t.id).is("undone_at", null).gt("expires_at", new Date().toISOString()).order("created_at", { ascending: false }).limit(1).maybeSingle();
  return data as { id: string; step_count: number; start_date: string; created_at: string; expires_at: string; request_text: string | null } | null;
}

/**
 * Resume a paused program. The open steps are re-dated from the resume date first (one path, one set of checks),
 * then the program is switched back on. If the re-date needs a confirmation, nothing changes until it is given.
 */
export async function resumeProgram(db: SupabaseClient, user: SessionUser, programId: string, opts: { startDate?: IsoDate | null; keepDates?: boolean; confirmLarge?: boolean } = {}) {
  if (!isManager(user)) throw new ActionError("Only managers and admins can resume a program", 403);
  const p = await getProgram(db, programId);
  if (p.status !== "paused") throw new ActionError("This program is not paused");
  let replanned: Awaited<ReturnType<typeof applyReplan>> | null = null;
  if (!opts.keepDates) {
    const date = opts.startDate ?? todayIn();
    try {
      replanned = await applyReplan(db, user, { scope: "program", id: programId }, { kind: "from", date }, { kind: "resume", confirmLarge: opts.confirmLarge, requestText: `Resume ${p.name}` });
    } catch (e) {
      // Nothing to move is fine: the program still resumes. Anything else (confirmation, a past date) stops here.
      if (!(e instanceof ActionError && e.data?.code === "nothing_to_move")) throw e;
    }
  }
  await markResumed(db, user, programId);
  return { replanned };
}
