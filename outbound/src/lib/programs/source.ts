import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { SessionUser } from "@/lib/auth/session";
import { ActionError } from "@/lib/campaigns/actions";
import { logActivity } from "@/lib/activity/log";
import { parseSheetId, primaryTabs } from "@/lib/sheet-sync/sources";
import { getProgram, isManager } from "./service";

export type ProgramSource = {
  programId: string; sheetId: string; masterTab: string; contactsTab: string; idCode: string; enabled: boolean;
  lastSyncedAt: string | null; lastStatus: "ok" | "failed" | null; lastError: string | null;
};

const need = (u: SessionUser) => { if (!isManager(u)) throw new ActionError("Only managers and admins can connect a sheet", 403); };

/** The program's own sheet, or null. Also null while the database has not been given the sources table yet. */
export async function getProgramSource(db: SupabaseClient, programId: string): Promise<ProgramSource | null> {
  const { data, error } = await db.from("program_sources").select("program_id, sheet_id, master_tab, contacts_tab, id_code, enabled, last_synced_at, last_status, last_error").eq("program_id", programId).maybeSingle();
  if (error || !data) return null;
  return { programId, sheetId: data.sheet_id as string, masterTab: data.master_tab as string, contactsTab: data.contacts_tab as string, idCode: data.id_code as string, enabled: !!data.enabled, lastSyncedAt: data.last_synced_at as string | null, lastStatus: data.last_status as "ok" | "failed" | null, lastError: data.last_error as string | null };
}

/** Short code from a program name: "CPG Pricing" -> CPG, "Healthcare Legal" -> HL. */
export function suggestCode(name: string): string {
  const words = name.toUpperCase().replace(/[^A-Z ]/g, " ").split(/\s+/).filter(Boolean);
  const raw = words.length === 1 ? words[0].slice(0, 4) : words.map((w) => w[0]).join("").slice(0, 6);
  const code = raw.length >= 2 ? raw : (raw + "XX").slice(0, 2);
  return code === "ACC" || code === "CON" ? `${code}X` : code;
}

const Input = z.object({
  sheet: z.string().trim().min(1, "Paste the sheet link"),
  masterTab: z.string().trim().min(1).max(100).default("Master"),
  contactsTab: z.string().trim().min(1).max(100).default(primaryTabs().contacts),
  idCode: z.string().trim().toUpperCase().regex(/^[A-Z]{2,6}$/, "The code is 2 to 6 letters, like CPG").refine((c) => c !== "ACC" && c !== "CON", "Pick a different code"),
});

export async function saveProgramSource(db: SupabaseClient, user: SessionUser, programId: string, raw: z.input<typeof Input>) {
  need(user);
  const program = await getProgram(db, programId);
  if (program.is_default) throw new ActionError("The original program already has its sheet. Connect sheets to the programs you add.");
  const v = Input.safeParse(raw);
  if (!v.success) throw new ActionError(v.error.issues[0]?.message ?? "Check the details");
  const sheetId = parseSheetId(v.data.sheet);
  if (!sheetId) throw new ActionError("That does not look like a Google Sheets link");

  const existing = await getProgramSource(db, programId);
  // The code is part of every ID. Changing it after the first sync would orphan rows, so it is fixed once set.
  if (existing && existing.idCode !== v.data.idCode) throw new ActionError(`The code ${existing.idCode} is already in the IDs in this sheet and cannot change`);
  const { data: taken } = await db.from("program_sources").select("program_id").eq("id_code", v.data.idCode).neq("program_id", programId).maybeSingle();
  if (taken) throw new ActionError(`The code ${v.data.idCode} is used by another program`);
  // A sheet can feed one program only: two programs reading the same rows would fight over them.
  const { data: sameSheet } = await db.from("program_sources").select("program_id").eq("sheet_id", sheetId).eq("master_tab", v.data.masterTab).neq("program_id", programId).maybeSingle();
  if (sameSheet) throw new ActionError("Another program already reads this tab of this sheet");

  const row = { program_id: programId, sheet_id: sheetId, master_tab: v.data.masterTab, contacts_tab: v.data.contactsTab, id_code: v.data.idCode, enabled: true, created_by: user.id };
  const { error } = existing
    ? await db.from("program_sources").update({ sheet_id: sheetId, master_tab: v.data.masterTab, contacts_tab: v.data.contactsTab, enabled: true }).eq("program_id", programId)
    : await db.from("program_sources").insert(row);
  if (error) throw new ActionError(error.message.includes("program_sources") ? "Run the latest database update (10-program-sources.sql) first" : error.message);
  await logActivity(db, { entityType: "program", entityId: programId, action: existing ? "sheet_updated" : "sheet_connected", actorId: user.id, after: { code: v.data.idCode, masterTab: v.data.masterTab, contactsTab: v.data.contactsTab } });
  return { code: v.data.idCode };
}

/** Turns the sheet off. Accounts and people already imported stay as they are. */
export async function disconnectProgramSource(db: SupabaseClient, user: SessionUser, programId: string) {
  need(user);
  const existing = await getProgramSource(db, programId);
  if (!existing) return {};
  await db.from("program_sources").update({ enabled: false }).eq("program_id", programId);
  await logActivity(db, { entityType: "program", entityId: programId, action: "sheet_disconnected", actorId: user.id });
  return {};
}
