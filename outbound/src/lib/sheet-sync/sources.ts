import type { SupabaseClient } from "@supabase/supabase-js";
import { idScheme, PRIMARY_SCHEME, type IdScheme } from "./identity";

/**
 * Where a sync reads from. The original sheet is the primary source and needs no setup row. Each program that has its
 * own sheet adds one more, with the same Master and Contacts layout and its own ID code.
 */
export type SyncSource = {
  /** "primary" or the program's ID code, used to keep data quality items apart. */
  key: string;
  programId: string | null;
  label: string;
  sheetId: string | null;
  tabs: { master: string; contacts: string };
  scheme: IdScheme;
};

export function primaryTabs() {
  return {
    master: process.env.SHEET_MASTER_TAB || "Master",
    contacts: process.env.SHEET_CONTACTS_TAB || "Contacts (Wiza + Evaboot)",
  };
}

/** A Google Sheets link or a bare ID, to the ID. Returns null when it is neither. */
export function parseSheetId(input: string): string | null {
  const t = input.trim();
  const m = t.match(/\/spreadsheets\/d\/([A-Za-z0-9_-]{20,})/);
  if (m) return m[1];
  return /^[A-Za-z0-9_-]{20,}$/.test(t) ? t : null;
}

/** The sheet code a sheet-side account ID belongs to: ACC-001 is the primary sheet, ACC-CPG-001 is CPG. */
export function sourceKeyOfAccountId(sheetAccountId: string): string {
  const m = sheetAccountId.match(/^ACC-([A-Z]{2,6})-\d+$/);
  return m ? m[1] : "primary";
}

/** Every sheet to sync. A database without the program sources table yet just has the primary sheet. */
export async function listSources(db: SupabaseClient): Promise<SyncSource[]> {
  const { data: app } = await db.from("app_settings").select("sheet_id").maybeSingle();
  const primary: SyncSource = {
    key: "primary", programId: null, label: "Original sheet",
    sheetId: (app?.sheet_id as string | null) || process.env.GOOGLE_SHEET_ID || null,
    tabs: primaryTabs(), scheme: PRIMARY_SCHEME,
  };
  const { data, error } = await db.from("program_sources").select("program_id, sheet_id, master_tab, contacts_tab, id_code").eq("enabled", true).order("created_at");
  if (error || !data?.length) return [primary];
  const { data: progs } = await db.from("programs").select("id, name").in("id", data.map((s) => s.program_id as string)).is("deleted_at", null);
  const nameOf = new Map((progs ?? []).map((p) => [p.id as string, p.name as string]));
  const extra: SyncSource[] = data.filter((s) => nameOf.has(s.program_id as string)).map((s) => ({
    key: s.id_code as string, programId: s.program_id as string, label: nameOf.get(s.program_id as string)!,
    sheetId: s.sheet_id as string, tabs: { master: s.master_tab as string, contacts: s.contacts_tab as string }, scheme: idScheme(s.id_code as string),
  }));
  return [primary, ...extra];
}

/** The sheet an account lives in, from its ID. Null when that program's sheet is switched off or gone. */
export async function sourceForAccount(db: SupabaseClient, sheetAccountId: string): Promise<SyncSource | null> {
  const key = sourceKeyOfAccountId(sheetAccountId);
  return (await listSources(db)).find((s) => s.key === key) ?? null;
}
