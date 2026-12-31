import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { SessionUser } from "@/lib/auth/session";
import { ActionError } from "@/lib/campaigns/actions";
import { logActivity } from "@/lib/activity/log";
import { postPlaybookSubmitted } from "@/lib/slack/posts";
import { canDo, checkBody, playbookSection, type PlaybookStatus } from "./playbook-rules";
import { asMode, canDraft, type PlaybookMode } from "./playbook-mode";

const COLS = "id, program_id, version_no, title, body, source, source_name, cloned_from, status, created_by, submitted_by, submitted_at, decided_by, decided_at, decision_note, self_approved, created_at, updated_at";

export type PlaybookVersion = {
  id: string; program_id: string; version_no: number; title: string; body: string; source: "written" | "uploaded" | "cloned"; source_name: string | null; cloned_from: string | null;
  status: PlaybookStatus; created_by: string | null; submitted_by: string | null; submitted_at: string | null; decided_by: string | null; decided_at: string | null; decision_note: string | null; self_approved: boolean; created_at: string; updated_at: string;
};

export const VersionInput = z.object({ title: z.string().trim().min(1, "Give it a title").max(120), body: z.string(), source: z.enum(["written", "uploaded"]).default("written"), sourceName: z.string().trim().max(200).nullish() });

const manager = (u: SessionUser) => { if (u.role !== "admin" && u.role !== "manager") throw new ActionError("Only managers and admins can change a program playbook", 403); };

export async function listPlaybooks(db: SupabaseClient, programId: string): Promise<{ ready: boolean; versions: PlaybookVersion[] }> {
  const { data, error } = await db.from("program_playbooks").select(COLS).eq("program_id", programId).order("version_no", { ascending: false });
  if (error) return { ready: false, versions: [] };
  return { ready: true, versions: (data ?? []) as PlaybookVersion[] };
}

async function getVersion(db: SupabaseClient, id: string, programId: string): Promise<PlaybookVersion> {
  const { data } = await db.from("program_playbooks").select(COLS).eq("id", id).eq("program_id", programId).maybeSingle();
  if (!data) throw new ActionError("That playbook version was not found", 404);
  return data as PlaybookVersion;
}

async function programName(db: SupabaseClient, id: string): Promise<string> {
  const { data } = await db.from("programs").select("name").eq("id", id).is("deleted_at", null).maybeSingle();
  if (!data) throw new ActionError("Program not found", 404);
  return data.name as string;
}

/**
 * What Claude should read for an account's program: the mode, and the approved playbook as a section when there is one.
 * Tolerates the new tables or column not being there yet (everything then behaves as the original Coupa playbook).
 */
export async function playbookContextForAccount(db: SupabaseClient, accountId: string): Promise<{ mode: PlaybookMode; section: string | null; programName: string | null }> {
  const none = { mode: "standard" as PlaybookMode, section: null, programName: null };
  try {
    const { data: a } = await db.from("accounts").select("program_id").eq("id", accountId).maybeSingle();
    if (!a?.program_id) return none;
    let p: { name: string; playbook_mode?: string | null } | null = null;
    const withMode = await db.from("programs").select("name, playbook_mode").eq("id", a.program_id).maybeSingle();
    if (withMode.error) p = (await db.from("programs").select("name").eq("id", a.program_id).maybeSingle()).data as { name: string } | null;
    else p = withMode.data as { name: string; playbook_mode: string | null } | null;
    if (!p) return none;
    const { data: pb } = await db.from("program_playbooks").select("version_no, title, body").eq("program_id", a.program_id).eq("status", "approved").maybeSingle();
    return { mode: asMode(p.playbook_mode), programName: p.name, section: pb ? playbookSection({ programName: p.name, versionNo: pb.version_no as number, title: pb.title as string, body: pb.body as string }) : null };
  } catch {
    return none;
  }
}

/** The section only, for callers that do not care about the mode. */
export async function playbookSectionForAccount(db: SupabaseClient, accountId: string): Promise<string | null> {
  return (await playbookContextForAccount(db, accountId)).section;
}

/** Can this account be drafted for? A program on its own playbook needs an approved one first. */
export async function draftingAllowed(db: SupabaseClient, accountId: string) {
  const c = await playbookContextForAccount(db, accountId);
  return { ...c, verdict: canDraft(c.mode, !!c.section, c.programName ?? "This program") };
}

/** Programs that cannot draft yet: on their own playbook with none approved. */
export async function undraftableProgramIds(db: SupabaseClient): Promise<Set<string>> {
  try {
    const { data: own, error } = await db.from("programs").select("id").eq("playbook_mode", "own").is("deleted_at", null);
    if (error || !own?.length) return new Set();
    const { data: live } = await db.from("program_playbooks").select("program_id").eq("status", "approved").in("program_id", own.map((r) => r.id as string));
    const ok = new Set((live ?? []).map((r) => r.program_id as string));
    return new Set(own.map((r) => r.id as string).filter((id) => !ok.has(id)));
  } catch {
    return new Set();
  }
}

async function nextVersionNo(db: SupabaseClient, programId: string) {
  const { data } = await db.from("program_playbooks").select("version_no").eq("program_id", programId).order("version_no", { ascending: false }).limit(1);
  return ((data?.[0]?.version_no as number | undefined) ?? 0) + 1;
}

async function insertVersion(db: SupabaseClient, user: SessionUser, programId: string, d: { title: string; body: string; source: "written" | "uploaded" | "cloned"; sourceName: string | null; clonedFrom: string | null }) {
  const checked = checkBody(d.body);
  if (!checked.ok) throw new ActionError(checked.error);
  const { data: tableOk, error: tErr } = await db.from("program_playbooks").select("id").eq("program_id", programId).limit(1);
  if (tErr) throw new ActionError("Run the latest database update (go-live file 12) first, then try again.", 409);
  void tableOk;
  const { data, error } = await db.from("program_playbooks").insert({ program_id: programId, version_no: await nextVersionNo(db, programId), title: d.title, body: checked.text, source: d.source, source_name: d.sourceName, cloned_from: d.clonedFrom, status: "draft", created_by: user.id }).select(COLS).single();
  if (error) throw new ActionError(error.message.includes("duplicate") ? "Someone just saved another version. Refresh and try again." : error.message, 409);
  await logActivity(db, { entityType: "program", entityId: programId, action: "playbook_drafted", actorId: user.id, after: { versionNo: data.version_no, source: d.source, chars: checked.text.length } });
  return { version: data as PlaybookVersion, warnings: checked.warnings };
}

export async function createPlaybook(db: SupabaseClient, user: SessionUser, programId: string, input: z.infer<typeof VersionInput>) {
  manager(user);
  await programName(db, programId);
  return insertVersion(db, user, programId, { title: input.title, body: input.body, source: input.source, sourceName: input.sourceName ?? null, clonedFrom: null });
}

/** Copies another program's live playbook, or this program's own, into a fresh draft. */
export async function clonePlaybook(db: SupabaseClient, user: SessionUser, programId: string, fromProgramId: string) {
  manager(user);
  await programName(db, programId);
  const from = await programName(db, fromProgramId);
  const { data: live } = await db.from("program_playbooks").select(COLS).eq("program_id", fromProgramId).eq("status", "approved").maybeSingle();
  if (!live) throw new ActionError(`${from} has no live playbook to copy yet.`);
  const v = live as PlaybookVersion;
  return insertVersion(db, user, programId, { title: fromProgramId === programId ? v.title : `${v.title} (from ${from})`.slice(0, 120), body: v.body, source: "cloned", sourceName: fromProgramId === programId ? `Version ${v.version_no}` : `${from}, version ${v.version_no}`, clonedFrom: v.id });
}

export async function updatePlaybook(db: SupabaseClient, user: SessionUser, programId: string, id: string, input: { title: string; body: string }) {
  const v = await getVersion(db, id, programId);
  const ok = canDo("edit", { status: v.status, submittedBy: v.submitted_by, createdBy: v.created_by }, { id: user.id!, role: user.role });
  if (!ok.ok) throw new ActionError(ok.reason, 409);
  const checked = checkBody(input.body);
  if (!checked.ok) throw new ActionError(checked.error);
  const title = input.title.trim();
  if (!title) throw new ActionError("Give it a title");
  const { error } = await db.from("program_playbooks").update({ title: title.slice(0, 120), body: checked.text, status: "draft", decision_note: null, updated_at: new Date().toISOString() }).eq("id", id).in("status", ["draft", "rejected"]);
  if (error) throw new ActionError(error.message, 500);
  return { warnings: checked.warnings };
}

export async function actOnPlaybook(db: SupabaseClient, user: SessionUser, programId: string, id: string, action: "submit" | "withdraw" | "approve" | "reject", note?: string | null) {
  const v = await getVersion(db, id, programId);
  const ok = canDo(action, { status: v.status, submittedBy: v.submitted_by, createdBy: v.created_by }, { id: user.id!, role: user.role });
  if (!ok.ok) throw new ActionError(ok.reason, ok.reason.startsWith("Only managers") ? 403 : 409);
  const now = new Date().toISOString();
  const log = (a: string, extra: Record<string, unknown> = {}) => logActivity(db, { entityType: "program", entityId: v.program_id, action: a, actorId: user.id, after: { versionNo: v.version_no, ...extra } });

  if (action === "submit") {
    const checked = checkBody(v.body);
    if (!checked.ok) throw new ActionError(checked.error);
    const { data } = await db.from("program_playbooks").update({ status: "pending", submitted_by: user.id, submitted_at: now, decision_note: null, updated_at: now }).eq("id", id).in("status", ["draft", "rejected"]).select("id");
    if (!data?.length) throw new ActionError("It changed while you were sending it. Refresh and try again.", 409);
    await log("playbook_submitted");
    await postPlaybookSubmitted(db, { programId: v.program_id, title: v.title, versionNo: v.version_no, byName: user.name });
    return { status: "pending" as const };
  }
  if (action === "withdraw") {
    const { data } = await db.from("program_playbooks").update({ status: "draft", updated_at: now }).eq("id", id).eq("status", "pending").select("id");
    if (!data?.length) throw new ActionError("It is no longer waiting for approval", 409);
    await log("playbook_withdrawn");
    return { status: "draft" as const };
  }
  if (action === "reject") {
    if (!note?.trim()) throw new ActionError("Say what to change, so the author knows what to fix");
    const { data } = await db.from("program_playbooks").update({ status: "rejected", decided_by: user.id, decided_at: now, decision_note: note.trim().slice(0, 500), updated_at: now }).eq("id", id).eq("status", "pending").select("id");
    if (!data?.length) throw new ActionError("It is no longer waiting for approval", 409);
    await log("playbook_rejected", { note: note.trim().slice(0, 500) });
    return { status: "rejected" as const };
  }
  // approve: the one live version is swapped, never two at once
  const { data: prior } = await db.from("program_playbooks").select("id").eq("program_id", v.program_id).eq("status", "approved");
  for (const p of prior ?? []) await db.from("program_playbooks").update({ status: "retired", updated_at: now }).eq("id", p.id as string);
  const { data: done, error } = await db.from("program_playbooks").update({ status: "approved", decided_by: user.id, decided_at: now, decision_note: note?.trim() || null, self_approved: !!ok.selfApproved, updated_at: now }).eq("id", id).eq("status", "pending").select("id");
  if (error || !done?.length) {
    for (const p of prior ?? []) await db.from("program_playbooks").update({ status: "approved" }).eq("id", p.id as string);
    throw new ActionError(error?.message ?? "It is no longer waiting for approval", 409);
  }
  await log("playbook_approved", { selfApproved: !!ok.selfApproved, replaced: (prior ?? []).length });
  return { status: "approved" as const, selfApproved: !!ok.selfApproved };
}

/** Switch the program playbook off: drafts go back to the team skill and the plays. The version is kept. */
export async function retireLivePlaybook(db: SupabaseClient, user: SessionUser, programId: string) {
  manager(user);
  const { data } = await db.from("program_playbooks").update({ status: "retired", updated_at: new Date().toISOString() }).eq("program_id", programId).eq("status", "approved").select("version_no");
  if (!data?.length) throw new ActionError("This program has no live playbook", 409);
  await logActivity(db, { entityType: "program", entityId: programId, action: "playbook_switched_off", actorId: user.id, after: { versionNo: data[0].version_no } });
  return { switchedOff: true };
}
