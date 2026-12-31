import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { SessionUser } from "@/lib/auth/session";
import { ActionError } from "@/lib/campaigns/actions";
import { logActivity } from "@/lib/activity/log";
import { ruleFrom, type PoolRule } from "./pool";
import { checkBody } from "./playbook-rules";
import { actOnPlaybook, createPlaybook } from "./playbook";
import { effectiveStatus, snoozeUntil, type ProgramStatus, type SnoozePreset } from "./status";

export type Program = {
  id: string; name: string; description: string | null;
  status: string; muted_until: string | null; paused_at: string | null; paused_by: string | null; pause_reason: string | null;
  owner_id: string | null; slack_channel_id: string | null; notify: Record<string, boolean>; always_positive: boolean;
  targets: Record<string, number>; is_default: boolean; created_at: string;
};

const COLS = "id, name, description, status, muted_until, paused_at, paused_by, pause_reason, owner_id, slack_channel_id, notify, always_positive, targets, is_default, created_at";

export const isManager = (u: SessionUser) => u.role === "admin" || u.role === "manager";
const needManager = (u: SessionUser) => { if (!isManager(u)) throw new ActionError("Only managers and admins can change programs", 403); };

export async function listPrograms(db: SupabaseClient): Promise<Program[]> {
  const { data, error } = await db.from("programs").select(COLS).is("deleted_at", null).order("is_default", { ascending: false }).order("name");
  if (error) throw new Error(error.message);
  return (data ?? []) as Program[];
}

export async function getProgram(db: SupabaseClient, id: string): Promise<Program> {
  const { data } = await db.from("programs").select(COLS).eq("id", id).is("deleted_at", null).maybeSingle();
  if (!data) throw new ActionError("Program not found", 404);
  return data as Program;
}

/** Account ids per program, for counts. */
export async function accountCounts(db: SupabaseClient): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  for (let from = 0; ; from += 1000) {
    const { data } = await db.from("accounts").select("program_id").is("deleted_at", null).eq("archived", false).range(from, from + 999);
    for (const a of data ?? []) if (a.program_id) out.set(a.program_id as string, (out.get(a.program_id as string) ?? 0) + 1);
    if (!data || data.length < 1000) return out;
  }
}

/** Accounts whose program is paused right now. Used wherever work would otherwise appear: Today, the send queue, metrics. */
export async function pausedAccountIds(db: SupabaseClient): Promise<Set<string>> {
  const { data: progs } = await db.from("programs").select("id").eq("status", "paused").is("deleted_at", null);
  const ids = (progs ?? []).map((p) => p.id as string);
  const out = new Set<string>();
  if (!ids.length) return out;
  for (let from = 0; ; from += 1000) {
    const { data } = await db.from("accounts").select("id").in("program_id", ids).range(from, from + 999);
    for (const a of data ?? []) out.add(a.id as string);
    if (!data || data.length < 1000) return out;
  }
}

/** The program an account is in, or null if the program tables are not there yet. */
export async function programOfAccount(db: SupabaseClient, accountId: string): Promise<Program | null> {
  const { data: a } = await db.from("accounts").select("program_id").eq("id", accountId).maybeSingle();
  if (!a?.program_id) return null;
  const { data } = await db.from("programs").select(COLS).eq("id", a.program_id).maybeSingle();
  return (data as Program | null) ?? null;
}

/** Throws a friendly 409 when the account's program is paused. Called before anything is sent or launched. */
export async function assertNotPaused(db: SupabaseClient, accountId: string) {
  const p = await programOfAccount(db, accountId);
  if (p && effectiveStatus(p) === "paused") throw new ActionError(`The program "${p.name}" is paused. Resume it to send or launch.`, 409, { code: "program_paused" });
}

const Name = z.string().trim().min(2, "Give the program a name").max(80);

export const NewPlaybook = z.object({ title: z.string().trim().min(1, "Give the playbook a title").max(120), body: z.string(), source: z.enum(["written", "uploaded"]).default("written"), sourceName: z.string().trim().max(200).nullish(), submit: z.boolean().default(true) });

/**
 * A new program must say which playbook it drafts from. "standard" is the original Coupa playbook. "own" means it has
 * its own, which can be given now (uploaded or written) or later; until a manager approves one, the program cannot draft.
 */
export async function createProgram(db: SupabaseClient, user: SessionUser, input: { name: string; description?: string | null; ownerId?: string | null; playbookMode: "standard" | "own"; playbook?: z.input<typeof NewPlaybook> | null }) {
  needManager(user);
  const name = Name.parse(input.name);
  if (input.playbookMode !== "standard" && input.playbookMode !== "own") throw new ActionError("Choose which playbook this program uses");
  const pb = input.playbookMode === "own" && input.playbook ? NewPlaybook.parse(input.playbook) : null;
  // Check the playbook text before anything is created, so a bad upload never leaves a half-made program.
  if (pb) { const c = checkBody(pb.body); if (!c.ok) throw new ActionError(c.error); }
  const { data, error } = await db.from("programs").insert({ name, description: input.description?.trim() || null, owner_id: input.ownerId ?? user.id, created_by: user.id, playbook_mode: input.playbookMode }).select("id").single();
  if (error) {
    if (error.code === "23505") throw new ActionError("A program with that name already exists");
    if (/playbook_mode/.test(error.message)) throw new ActionError("Run the latest database update (go-live file 13) first, then try again.", 409);
    throw new ActionError(error.message);
  }
  await logActivity(db, { entityType: "program", entityId: data.id, action: "created", actorId: user.id, after: { name, playbookMode: input.playbookMode } });
  let playbookId: string | null = null;
  let submitted = false;
  if (pb) {
    const made = await createPlaybook(db, user, data.id as string, { title: pb.title, body: pb.body, source: pb.source, sourceName: pb.sourceName ?? null });
    playbookId = made.version.id;
    if (pb.submit) { await actOnPlaybook(db, user, data.id as string, playbookId, "submit"); submitted = true; }
  }
  return { id: data.id as string, playbookId, submitted };
}

/** Change which playbook an existing program drafts from. Drafts already written are not touched. */
export async function setPlaybookMode(db: SupabaseClient, user: SessionUser, programId: string, mode: "standard" | "own") {
  needManager(user);
  const p = await getProgram(db, programId);
  const { error } = await db.from("programs").update({ playbook_mode: mode }).eq("id", programId);
  if (error) throw new ActionError(/playbook_mode/.test(error.message) ? "Run the latest database update (go-live file 13) first, then try again." : error.message, /playbook_mode/.test(error.message) ? 409 : 500);
  await logActivity(db, { entityType: "program", entityId: programId, action: "playbook_mode_changed", actorId: user.id, after: { name: p.name, mode } });
  return { mode };
}

const Settings = z.object({
  name: Name.optional(),
  description: z.string().trim().max(500).nullish(),
  ownerId: z.string().uuid().nullish(),
  slackChannelId: z.string().trim().regex(/^[CG][A-Z0-9]{6,}$/, "Channel ID looks like C0123ABCD").or(z.literal("")).nullish(),
  notify: z.record(z.string(), z.boolean()).optional(),
  alwaysPositive: z.boolean().optional(),
  /** What the program is aiming for, counted from its start date. Empty or missing keys mean no target. */
  targets: z.object({ launched: z.number().int().min(0).max(100000).nullish(), penetration: z.number().min(0).max(100).nullish(), replies: z.number().int().min(0).max(100000).nullish(), meetings: z.number().int().min(0).max(100000).nullish() }).optional(),
  startsOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).or(z.literal("")).nullish(),
  endsOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).or(z.literal("")).nullish(),
});

export async function updateProgramSettings(db: SupabaseClient, user: SessionUser, id: string, raw: z.input<typeof Settings>) {
  needManager(user);
  const v = Settings.parse(raw);
  const before = await getProgram(db, id);
  const patch: Record<string, unknown> = {};
  if (v.name !== undefined) patch.name = v.name;
  if (v.description !== undefined) patch.description = v.description || null;
  if (v.ownerId !== undefined) patch.owner_id = v.ownerId;
  if (v.slackChannelId !== undefined) patch.slack_channel_id = v.slackChannelId || null;
  if (v.notify !== undefined) patch.notify = v.notify;
  if (v.alwaysPositive !== undefined) patch.always_positive = v.alwaysPositive;
  if (v.targets !== undefined) patch.targets = Object.fromEntries(Object.entries(v.targets).filter(([, n]) => typeof n === "number" && n > 0));
  if (v.startsOn !== undefined) patch.starts_on = v.startsOn || null;
  if (v.endsOn !== undefined) patch.ends_on = v.endsOn || null;
  if (patch.starts_on && patch.ends_on && String(patch.ends_on) <= String(patch.starts_on)) throw new ActionError("The end date has to be after the start date");
  if (!Object.keys(patch).length) return {};
  const { error } = await db.from("programs").update(patch).eq("id", id);
  if (error && /starts_on|ends_on/.test(error.message)) throw new ActionError("Run the latest database update (10-program-sources.sql) first, then save again");
  if (error) throw new ActionError(error.code === "23505" ? "A program with that name already exists" : error.message);
  await logActivity(db, { entityType: "program", entityId: id, action: "settings_updated", actorId: user.id, before: { name: before.name }, after: patch });
  return {};
}

/** Mute: Slack stays quiet, work carries on. Auto-resumes at the end of the snooze. */
export async function muteProgram(db: SupabaseClient, user: SessionUser, id: string, preset: SnoozePreset) {
  needManager(user);
  const p = await getProgram(db, id);
  if (effectiveStatus(p) === "paused") throw new ActionError("A paused program is already quiet. Resume it first, then mute if you want.");
  const until = snoozeUntil(preset);
  await db.from("programs").update({ status: "muted", muted_until: until }).eq("id", id);
  await logActivity(db, { entityType: "program", entityId: id, action: "muted", actorId: user.id, after: { until, preset } });
  return { mutedUntil: until };
}

export async function unmuteProgram(db: SupabaseClient, user: SessionUser, id: string) {
  needManager(user);
  const p = await getProgram(db, id);
  if (p.status === "paused") throw new ActionError("This program is paused. Use Resume.");
  await db.from("programs").update({ status: "active", muted_until: null }).eq("id", id);
  await logActivity(db, { entityType: "program", entityId: id, action: "unmuted", actorId: user.id });
  return {};
}

/**
 * Pause stops the motion: nothing sends, nothing is due, nothing launches. Replies are still detected.
 * Anything waiting in the send queue comes back out so nobody sends by accident.
 */
export async function pauseProgram(db: SupabaseClient, user: SessionUser, id: string, reason: string | null) {
  needManager(user);
  const p = await getProgram(db, id);
  if (p.status === "paused") throw new ActionError("This program is already paused");
  const { error } = await db.from("programs").update({ status: "paused", muted_until: null, paused_at: new Date().toISOString(), paused_by: user.id, pause_reason: reason?.trim() || null }).eq("id", id);
  if (error) throw new ActionError(error.message, 500);
  const pulled = await clearQueuedForProgram(db, id);
  await logActivity(db, { entityType: "program", entityId: id, action: "paused", actorId: user.id, after: { reason: reason?.trim() || null, pulledFromQueue: pulled } });
  return { pulledFromQueue: pulled };
}

/** Marks the program running again. The caller re-dates the open steps first (see replan service), then calls this. */
export async function markResumed(db: SupabaseClient, user: SessionUser, id: string) {
  const p = await getProgram(db, id);
  if (p.status !== "paused") throw new ActionError("This program is not paused");
  await db.from("programs").update({ status: "active", paused_at: null, paused_by: null, pause_reason: null, muted_until: null }).eq("id", id);
  await logActivity(db, { entityType: "program", entityId: id, action: "resumed", actorId: user.id, before: { pausedAt: p.paused_at, reason: p.pause_reason } });
}

async function clearQueuedForProgram(db: SupabaseClient, programId: string): Promise<number> {
  const ids: string[] = [];
  for (let from = 0; ; from += 1000) {
    const { data } = await db.from("accounts").select("id").eq("program_id", programId).range(from, from + 999);
    ids.push(...(data ?? []).map((a) => a.id as string));
    if (!data || data.length < 1000) break;
  }
  let n = 0;
  for (let i = 0; i < ids.length; i += 100) {
    const { data: camps } = await db.from("campaigns").select("id").in("account_id", ids.slice(i, i + 100));
    const cids = (camps ?? []).map((c) => c.id as string);
    for (let j = 0; j < cids.length; j += 100) {
      const { data } = await db.from("steps").update({ send_state: null, send_after: null, send_queued_by: null, send_queued_at: null }).in("campaign_id", cids.slice(j, j + 100)).eq("send_state", "queued").select("id");
      n += data?.length ?? 0;
    }
  }
  return n;
}

/** Move accounts into a program. Phase 2 does this from a sheet; this is the manual route. */
export async function assignAccounts(db: SupabaseClient, user: SessionUser, programId: string, accountIds: string[]) {
  needManager(user);
  await getProgram(db, programId);
  const ids = [...new Set(accountIds)].slice(0, 500);
  if (!ids.length) throw new ActionError("Pick at least one account");
  const { error } = await db.from("accounts").update({ program_id: programId }).in("id", ids);
  if (error) throw new ActionError(error.message, 500);
  await logActivity(db, { entityType: "program", entityId: programId, action: "accounts_assigned", actorId: user.id, after: { count: ids.length } });
  return { moved: ids.length };
}

export type { ProgramStatus };

// ---------------------------------------------------------------------------------------------------
// Inbox pool: which connected mailboxes a program may send from
// ---------------------------------------------------------------------------------------------------


/** The pool rule for programs, or null each. Tolerates the tables not being there yet (nothing is restricted then). */
export async function poolRules(db: SupabaseClient, programIds: string[]): Promise<Map<string, PoolRule | null>> {
  const out = new Map<string, PoolRule | null>();
  const ids = [...new Set(programIds.filter(Boolean))];
  if (!ids.length) return out;
  const [{ data: progs, error: e1 }, { data: rows, error: e2 }] = await Promise.all([
    db.from("programs").select("id, name, allow_own_inbox").in("id", ids),
    db.from("program_mailboxes").select("program_id, mailbox_id").in("program_id", ids),
  ]);
  if (e1 || e2) { for (const id of ids) out.set(id, null); return out; }
  const by = new Map<string, string[]>();
  for (const r of rows ?? []) by.set(r.program_id as string, [...(by.get(r.program_id as string) ?? []), r.mailbox_id as string]);
  for (const p of progs ?? []) out.set(p.id as string, ruleFrom({ name: p.name as string, allow_own_inbox: p.allow_own_inbox as boolean | null }, by.get(p.id as string) ?? []));
  return out;
}

export async function poolRuleOfAccount(db: SupabaseClient, accountId: string): Promise<PoolRule | null> {
  const { data: a } = await db.from("accounts").select("program_id").eq("id", accountId).maybeSingle();
  if (!a?.program_id) return null;
  return (await poolRules(db, [a.program_id as string])).get(a.program_id as string) ?? null;
}

export const PoolInput = z.object({ mailboxIds: z.array(z.string().uuid()).max(50), allowOwnInbox: z.boolean() });

export async function getProgramPool(db: SupabaseClient, programId: string) {
  const { data: rows, error } = await db.from("program_mailboxes").select("mailbox_id").eq("program_id", programId);
  const { data: p } = await db.from("programs").select("allow_own_inbox").eq("id", programId).maybeSingle();
  return { ready: !error, mailboxIds: (rows ?? []).map((r) => r.mailbox_id as string), allowOwnInbox: p?.allow_own_inbox !== false };
}

export async function saveProgramPool(db: SupabaseClient, user: SessionUser, programId: string, input: z.infer<typeof PoolInput>) {
  needManager(user);
  const program = await getProgram(db, programId);
  const ids = [...new Set(input.mailboxIds)];
  if (ids.length) {
    const { data: found } = await db.from("mailboxes").select("id").in("id", ids);
    if ((found ?? []).length !== ids.length) throw new ActionError("One of those mailboxes no longer exists. Refresh and try again.");
  }
  if (ids.length && !input.allowOwnInbox) {
    // A pool nobody can send from would stall the program quietly, so say so before saving.
    const { data: ok } = await db.from("mailboxes").select("id").in("id", ids).eq("google_token_status", "ok").is("paused_at", null);
    if (!(ok ?? []).length) throw new ActionError("None of those mailboxes can send right now (disconnected or paused), and own inboxes are switched off. Nothing would be able to send.");
  }
  const before = await getProgramPool(db, programId);
  if (!before.ready) throw new ActionError("Run the latest database update (go-live file 11) first, then try again.", 409);
  const { error: d } = await db.from("program_mailboxes").delete().eq("program_id", programId);
  if (d) throw new ActionError(d.message, 500);
  if (ids.length) {
    const { error: i } = await db.from("program_mailboxes").insert(ids.map((mailbox_id) => ({ program_id: programId, mailbox_id, added_by: user.id })));
    if (i) throw new ActionError(i.message, 500);
  }
  const { error: u } = await db.from("programs").update({ allow_own_inbox: input.allowOwnInbox }).eq("id", programId);
  if (u) throw new ActionError(u.message, 500);
  await logActivity(db, { entityType: "program", entityId: programId, action: "inbox_pool_updated", actorId: user.id, before: { mailboxIds: before.mailboxIds, allowOwnInbox: before.allowOwnInbox }, after: { mailboxIds: ids, allowOwnInbox: input.allowOwnInbox, program: program.name } });
  return { saved: true, restricted: ids.length > 0 };
}
