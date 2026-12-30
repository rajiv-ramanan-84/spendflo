import { refreshPriorities } from "@/lib/jobs/daily";
import { googleFeedIO, ingestVendorSignals } from "@/lib/signals-feed/ingest";
import { resignOpenSteps } from "@/lib/writing/resign";
import { queueOvernightDrafts } from "@/lib/playbook/overnight";
import type { AutoDraftMode } from "@/lib/playbook/auto-draft";
import { refreshPlays } from "@/lib/playbook/service";
import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { readTab, writeCells } from "@/lib/google/sheets";
import { normalizeDomain, normalizeLinkedIn, PRIMARY_SCHEME, type IdScheme } from "./identity";
import { listSources, primaryTabs, type SyncSource } from "./sources";
import { crossProgramFlags } from "./cross";
import { guessPersona } from "./parse";
import { planSync, type DqIssue, type SyncPlan, type SyncSnapshot } from "./plan";
import { assertContactWritesAllowed, assertMasterWritesAllowed, planWriteback, type AccountWriteback, type CampaignStatus } from "./writeback";

export type SyncOptions = { dryRun?: boolean; triggeredBy?: string | null; /** Only this program's sheet. Omit to sync every sheet. */ programId?: string | null; /** Only this sheet, by its key ("primary" or the program's code). */ sourceKey?: string | null };

export type SourceResult = {
  key: string; programId: string | null; label: string; ok: boolean; runId: string | null;
  counts: SyncPlan["counts"] & { dqOpen: number; writebackCells: number; autoDraftQueued: number };
  fatal: string[]; missingWritebackColumns: string[]; error?: string;
};

export type SyncResult = {
  ok: boolean;
  dryRun: boolean;
  runId: string | null;
  counts: SyncPlan["counts"] & { dqOpen: number; writebackCells: number; autoDraftQueued: number };
  fatal: string[];
  missingWritebackColumns: string[];
  error?: string;
  /** One entry per sheet. The fields above describe the first sheet that ran. */
  sources: SourceResult[];
};

export function tabs() {
  return primaryTabs();
}

export async function sheetIdFor(db: SupabaseClient): Promise<string> {
  const { data } = await db.from("app_settings").select("sheet_id").maybeSingle();
  const id = data?.sheet_id || process.env.GOOGLE_SHEET_ID;
  if (!id) throw new Error("No sheet connected. Set it in Settings > Data or GOOGLE_SHEET_ID.");
  return id;
}

async function all<T>(q: PromiseLike<{ data: T[] | null; error: { message: string } | null }>): Promise<T[]> {
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return data ?? [];
}

async function loadSnapshot(db: SupabaseClient, scheme: IdScheme) {
  const [accounts, contacts, dnc, users] = await Promise.all([
    all<{ id: string; sheet_account_id: string; owner_id: string | null; sheet_deleted_at: string | null }>(
      db.from("accounts").select("id, sheet_account_id, owner_id, sheet_deleted_at").is("deleted_at", null),
    ),
    all<{ id: string; sheet_contact_key: string; account_id: string; title: string | null; persona: string | null; sheet_deleted_at: string | null }>(
      db.from("contacts").select("id, sheet_contact_key, account_id, title, persona, sheet_deleted_at").is("deleted_at", null),
    ),
    all<{ email: string | null; linkedin_url: string | null }>(db.from("do_not_contact").select("email, linkedin_url")),
    all<{ id: string; name: string; email: string }>(db.from("users").select("id, name, email").eq("active", true)),
  ]);

  const usersByName = new Map<string, string>();
  for (const u of users) {
    usersByName.set(u.name.trim().toLowerCase(), u.id);
    usersByName.set(u.email.split("@")[0].toLowerCase(), u.id);
  }
  // Only this sheet's own rows. Another sheet's accounts are never planned, flagged deleted or written back from here.
  const sheetIdByUuid = new Map(accounts.map((a) => [a.id, a.sheet_account_id]));
  const mine = accounts.filter((a) => scheme.accountRe.test(a.sheet_account_id ?? ""));
  const myContacts = contacts.filter((c) => scheme.contactRe.test(c.sheet_contact_key ?? ""));
  const snapshot: SyncSnapshot = {
    accounts: new Map(mine.map((a) => [a.sheet_account_id, { id: a.id, ownerId: a.owner_id, sheetDeleted: !!a.sheet_deleted_at }])),
    contacts: new Map(
      myContacts.map((c) => [c.sheet_contact_key, { id: c.id, title: c.title ?? "", accountSheetId: sheetIdByUuid.get(c.account_id) ?? "", sheetDeleted: !!c.sheet_deleted_at }]),
    ),
    dncEmails: new Set(dnc.map((d) => d.email?.toLowerCase()).filter((e): e is string => !!e)),
    dncLinkedIns: new Set(dnc.map((d) => normalizeLinkedIn(d.linkedin_url)).filter((l): l is string => !!l)),
    usersByName,
  };
  const personaByKey = new Map(myContacts.map((c) => [c.sheet_contact_key, c.persona]));
  return { snapshot, personaByKey };
}

const chunk = <T,>(xs: T[], n = 200) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

async function applyPlan(db: SupabaseClient, plan: SyncPlan, personaByKey: Map<string, string | null>, src: { key: string; programId: string | null }) {
  const now = new Date().toISOString();

  // Accounts. New rows carry owner and tier (first import only); existing rows get research fields only.
  const accountRow = (a: SyncPlan["accounts"][number]) => ({
    sheet_account_id: a.sheetAccountId,
    name: a.fields.name,
    domain: normalizeDomain(a.fields.domain),
    segment: a.fields.segment || null,
    icp_verdict: a.verdict,
    archived: a.archived,
    hq: a.fields.hq || null,
    revenue: a.fields.revenue || null,
    employees: a.fields.employees || null,
    ownership: a.fields.ownership || null,
    coupa_evidence: a.fields.coupa_evidence || null,
    trigger: a.fields.trigger || null,
    trigger_date: a.fields.trigger_date,
    signals: a.fields.signals || null,
    disqualifier_flags: a.fields.disqualifier_flags || null,
    outreach_angle: a.fields.outreach_angle || null,
    target_contact_notes: a.fields.target_contact_notes || null,
    do_not_contact: a.fields.do_not_contact,
    custom_fields: a.custom_fields,
    sheet_owner_hint: a.sheetOwnerHint,
    sheet_deleted_at: null,
    last_synced_at: now,
  });
  // New accounts join the sheet's program. Existing ones keep whatever program they are in now.
  const fresh = plan.accounts.filter((a) => a.isNew).map((a) => ({ ...accountRow(a), owner_id: a.ownerId, tier: a.tier, ...(src.programId ? { program_id: src.programId } : {}) }));
  const existing = plan.accounts.filter((a) => !a.isNew).map(accountRow);
  for (const part of chunk(fresh)) {
    const { error } = await db.from("accounts").insert(part);
    if (error) throw new Error(`Insert accounts: ${error.message}`);
  }
  for (const part of chunk(existing)) {
    const { error } = await db.from("accounts").upsert(part, { onConflict: "sheet_account_id" });
    if (error) throw new Error(`Update accounts: ${error.message}`);
  }

  const idRows = await all<{ id: string; sheet_account_id: string }>(db.from("accounts").select("id, sheet_account_id"));
  const accountUuid = new Map(idRows.map((r) => [r.sheet_account_id, r.id]));

  // Contacts. Sheet persona wins; a blank sheet persona keeps the app's, or a title guess for a new contact.
  const contactRows = plan.contacts.map((c) => ({
    sheet_contact_key: c.sheetContactKey,
    account_id: accountUuid.get(c.accountSheetId)!,
    full_name: c.fields.full_name,
    title: c.fields.title || null,
    persona: c.persona ?? personaByKey.get(c.sheetContactKey) ?? guessPersona(c.fields.title),
    seniority: c.fields.seniority || null,
    email: c.fields.email || null,
    email_status: c.fields.email_status || null,
    phone: c.fields.phone || null,
    linkedin_url: c.fields.linkedin_url || null,
    country: c.fields.country ?? "US",
    linkedin_signals: c.linkedin_signals,
    notes: c.fields.notes || null,
    exclude: c.fields.exclude,
    ...(c.doNotContact ? { do_not_contact: true } : {}),
    ...(c.changed ? { changed_flag: true } : {}),
    sheet_deleted_at: null,
  }));
  // Uniform column sets per batch (PostgREST bulk upsert needs them).
  const groups = new Map<string, typeof contactRows>();
  for (const r of contactRows) {
    const key = Object.keys(r).sort().join(",");
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  for (const rows of groups.values()) {
    for (const part of chunk(rows)) {
      const { error } = await db.from("contacts").upsert(part, { onConflict: "sheet_contact_key" });
      if (error) throw new Error(`Upsert contacts: ${error.message}`);
    }
  }

  // Deleted rows: flag, never delete.
  if (plan.flagDeletedAccounts.length) {
    await db.from("accounts").update({ sheet_deleted_at: now }).in("sheet_account_id", plan.flagDeletedAccounts);
  }
  if (plan.flagDeletedContacts.length) {
    await db.from("contacts").update({ sheet_deleted_at: now }).in("sheet_contact_key", plan.flagDeletedContacts);
  }

  // Tracks: a changed contact pauses; an excluded, do-not-contact or deleted contact stops (history kept).
  const contactIds = await all<{ id: string; sheet_contact_key: string }>(db.from("contacts").select("id, sheet_contact_key"));
  const uuidByKey = new Map(contactIds.map((c) => [c.sheet_contact_key, c.id]));
  const changed = plan.contacts.filter((c) => c.changed).map((c) => uuidByKey.get(c.sheetContactKey)!).filter(Boolean);
  const stopped = [
    ...plan.contacts.filter((c) => c.fields.exclude || c.doNotContact).map((c) => uuidByKey.get(c.sheetContactKey)!),
    ...plan.flagDeletedContacts.map((k) => uuidByKey.get(k)!),
  ].filter(Boolean);
  if (changed.length) {
    await db.from("contact_tracks").update({ status: "paused", pause_reason: "Contact changed in the sheet" })
      .in("contact_id", changed).in("status", ["not_started", "active"]);
  }
  if (stopped.length) {
    await db.from("contact_tracks").update({ status: "stopped", pause_reason: "Excluded or removed in the sheet" })
      .in("contact_id", stopped).in("status", ["not_started", "active", "paused"]);
  }

  await syncDataQuality(db, plan.dq, src.key);

  // Dated signals and the play each account earned. Runs before auto-draft so only live accounts get drafted.
  await refreshPlays(db, { accountIds: plan.accounts.map((a) => accountUuid.get(a.sheetAccountId)).filter((x): x is string => !!x) });

  // Focus Today ranks on level, so it follows a new signal or a changed account straight away, not at the next daily run.
  await refreshPriorities(db).catch(() => 0);

  // Drafts written before the signing rules get the right name, greeting and paragraphs.
  await resignOpenSteps(db).catch(() => 0);

  // Overnight drafts, if Settings > Claude spend says so (off by default: Claude writes when someone
  // clicks Generate). Super hot and Hot accounts are drafted in any tier, Warm follow the tier switch,
  // Nurture never. Nothing launches without the owner.
  const { data: settings } = await db.from("app_settings").select("auto_draft").maybeSingle();
  return queueOvernightDrafts(db, ((settings?.auto_draft as AutoDraftMode | undefined) ?? "off"));
}

/** Data quality is kept per sheet once the source column exists. Before that, there is only the one list. */
async function dqHasSourceKey(db: SupabaseClient) {
  const { error } = await db.from("data_quality_issues").select("source_key").limit(1);
  return !error;
}

async function syncDataQuality(db: SupabaseClient, issues: DqIssue[], sourceKey: string) {
  const scoped = await dqHasSourceKey(db);
  const q = (cols: string, status: string) => {
    const base = db.from("data_quality_issues").select(cols).eq("status", status);
    return scoped ? base.eq("source_key", sourceKey) : base;
  };
  const open = await all<{ id: string; sheet_tab: string; sheet_key: string | null; issue_type: string }>(q("id, sheet_tab, sheet_key, issue_type", "open") as never);
  // Rows someone chose to ignore stay ignored until the issue itself changes.
  const ignored = await all<{ sheet_tab: string; sheet_key: string | null; issue_type: string }>(q("sheet_tab, sheet_key, issue_type", "ignored") as never);
  const keyOf = (tab: string, key: string | null, type: string) => `${tab}|${key ?? ""}|${type}`;
  const current = new Map(issues.map((i) => [keyOf(i.tab, i.key, i.type), i]));
  const openByKey = new Map(open.map((o) => [keyOf(o.sheet_tab, o.sheet_key, o.issue_type), o]));
  const now = new Date().toISOString();

  const ignoredKeys = new Set(ignored.map((o) => keyOf(o.sheet_tab, o.sheet_key, o.issue_type)));
  const toInsert = [...current.entries()].filter(([k]) => !openByKey.has(k) && !ignoredKeys.has(k)).map(([, i]) => ({
    sheet_tab: i.tab, sheet_row: i.row, sheet_key: i.key, issue_type: i.type, details: i.details,
    ...(scoped ? { source_key: sourceKey } : {}),
  }));
  const stillOpen = open.filter((o) => current.has(keyOf(o.sheet_tab, o.sheet_key, o.issue_type))).map((o) => o.id);
  const resolved = open.filter((o) => !current.has(keyOf(o.sheet_tab, o.sheet_key, o.issue_type))).map((o) => o.id);

  for (const part of chunk(toInsert)) await db.from("data_quality_issues").insert(part);
  for (const part of chunk(stillOpen)) await db.from("data_quality_issues").update({ last_seen_at: now }).in("id", part);
  for (const part of chunk(resolved)) await db.from("data_quality_issues").update({ status: "resolved", resolved_at: now }).in("id", part);
}

async function writebackData(db: SupabaseClient): Promise<Map<string, AccountWriteback>> {
  const rows = await all<{
    sheet_account_id: string; campaign_status: CampaignStatus | null; last_touch: string | null;
    next_step_date: string | null; contacts_engaged: number; contacts_total: number;
  }>(db.from("account_rollup").select("sheet_account_id, campaign_status, last_touch, next_step_date, contacts_engaged, contacts_total"));
  return new Map(rows.map((r) => [r.sheet_account_id, {
    campaignStatus: r.campaign_status, lastTouch: r.last_touch, nextStepDate: r.next_step_date,
    contactsEngaged: r.contacts_engaged, contactsTotal: r.contacts_total,
  }]));
}

/** Accounts and people that belong to the other programs' sheets, to flag a company or person who is in two programs. */
async function loadOthers(db: SupabaseClient, scheme: IdScheme) {
  const [accounts, contacts, programs] = await Promise.all([
    all<{ sheet_account_id: string; name: string; domain: string | null; program_id: string | null }>(db.from("accounts").select("sheet_account_id, name, domain, program_id").is("deleted_at", null)),
    all<{ sheet_contact_key: string; full_name: string; email: string | null; account_id: string }>(db.from("contacts").select("sheet_contact_key, full_name, email, account_id").is("deleted_at", null)),
    all<{ id: string; name: string }>(db.from("programs").select("id, name").is("deleted_at", null)),
  ]);
  const programName = new Map(programs.map((p) => [p.id, p.name]));
  const accountProgram = new Map(accounts.map((a) => [a.sheet_account_id, a.program_id ? programName.get(a.program_id) ?? "another program" : "another program"]));
  return {
    accounts: accounts.filter((a) => !scheme.accountRe.test(a.sheet_account_id ?? "")).map((a) => ({ sheetAccountId: a.sheet_account_id, name: a.name, domain: a.domain, program: accountProgram.get(a.sheet_account_id) ?? "another program" })),
    contacts: contacts.filter((c) => c.sheet_contact_key && !scheme.contactRe.test(c.sheet_contact_key)).map((c) => ({ sheetContactKey: c.sheet_contact_key, fullName: c.full_name, email: c.email, program: "another program" })),
  };
}

export type SourceRef = { key: string; programId: string | null; scheme: IdScheme };
const PRIMARY_REF: SourceRef = { key: "primary", programId: null, scheme: PRIMARY_SCHEME };

/**
 * Plan and apply a sync from sheet values already in hand. Returns the cells
 * to write back (already checked against the write guards). Used by the
 * hourly sync and by local loading from exported tabs.
 */
export async function syncFromValues(db: SupabaseClient, master: string[][], contacts: string[][], opts: { dryRun?: boolean; source?: SourceRef; crossCheck?: boolean } = {}) {
  const src = opts.source ?? PRIMARY_REF;
  const { snapshot, personaByKey } = await loadSnapshot(db, src.scheme);
  const plan = planSync(master, contacts, snapshot, src.scheme);
  if (plan.ok && opts.crossCheck) plan.dq.push(...crossProgramFlags(plan, await loadOthers(db, src.scheme)));
  let autoDraftQueued = 0;
  let writebackCells = 0;
  let missingWritebackColumns: string[] = planWriteback(master, new Map()).missingColumns;
  let writes: SyncPlan["sheetWrites"] = [];

  if (plan.ok && !opts.dryRun) {
    autoDraftQueued = await applyPlan(db, plan, personaByKey, src);
    const wb = planWriteback(master, await writebackData(db));
    missingWritebackColumns = wb.missingColumns;
    writes = [...plan.sheetWrites, ...wb.writes];
    assertMasterWritesAllowed(master, writes);
    assertContactWritesAllowed(contacts, writes);
    writebackCells = wb.writes.length;
  }
  return { plan, writes, autoDraftQueued, writebackCells, missingWritebackColumns };
}

async function runOneSource(db: SupabaseClient, source: SyncSource, opts: SyncOptions, crossCheck: boolean): Promise<SourceResult> {
  const dryRun = !!opts.dryRun;
  const row: Record<string, unknown> = { kind: "sheet", dry_run: dryRun, triggered_by: opts.triggeredBy ?? null };
  if (source.programId) row.program_id = source.programId;
  const { data: run } = await db.from("sync_runs").insert(row).select("id").single();
  const runId: string | null = run?.id ?? null;
  const noteSource = async (ok: boolean, error: string | null) => {
    if (!source.programId || dryRun) return;
    await db.from("program_sources").update({ last_synced_at: new Date().toISOString(), last_status: ok ? "ok" : "failed", last_error: error }).eq("program_id", source.programId);
  };

  try {
    if (!source.sheetId) throw new Error("No sheet connected. Set it in Settings > Data or GOOGLE_SHEET_ID.");
    const [master, contacts] = await Promise.all([readTab(source.sheetId, source.tabs.master), readTab(source.sheetId, source.tabs.contacts)]);
    const r = await syncFromValues(db, master, contacts, { dryRun, source, crossCheck });
    if (r.writes.length) await writeCells(source.sheetId, source.tabs, r.writes);

    // Rows to check, not counting the ones someone chose to ignore.
    let openDq: number | null = null;
    if (!dryRun) {
      const scoped = await db.from("data_quality_issues").select("id", { count: "exact", head: true }).eq("status", "open").eq("source_key", source.key);
      openDq = scoped.error ? (await db.from("data_quality_issues").select("id", { count: "exact", head: true }).eq("status", "open")).count : scoped.count;
    }
    const counts = { ...r.plan.counts, dqOpen: openDq ?? r.plan.dq.length, writebackCells: r.writebackCells, autoDraftQueued: r.autoDraftQueued };
    const error = r.plan.ok ? null : r.plan.fatal.join("; ");
    await db.from("sync_runs").update({ status: r.plan.ok ? "ok" : "failed", finished_at: new Date().toISOString(), counts, error }).eq("id", runId);
    await noteSource(r.plan.ok, error);
    return { key: source.key, programId: source.programId, label: source.label, ok: r.plan.ok, runId, counts, fatal: r.plan.fatal, missingWritebackColumns: r.missingWritebackColumns };
  } catch (e) {
    const message = (e as Error).message;
    await db.from("sync_runs").update({ status: "failed", finished_at: new Date().toISOString(), error: message }).eq("id", runId);
    await noteSource(false, message);
    throw e;
  }
}

const EMPTY_COUNTS: SourceResult["counts"] = {
  masterRows: 0, accountsActive: 0, accountsArchived: 0, accountsNew: 0, accountsNotImported: 0, contactRows: 0, contactsImported: 0,
  contactsNew: 0, contactsNotImported: 0, idCellsWritten: 0, dqOpen: 0, writebackCells: 0, autoDraftQueued: 0,
};

/**
 * One full sync of every sheet: read, plan, apply, write IDs and status back. A dry run reads and plans only.
 * Each sheet is its own run, so one program's broken sheet never stops the others. Asking for a single program
 * (or having only the original sheet) behaves as before: a failure is thrown.
 */
export async function runSheetSync(opts: SyncOptions = {}): Promise<SyncResult> {
  const db = supabaseAdmin();
  if (!db) throw new Error("Database is not configured");
  const dryRun = !!opts.dryRun;

  const all_ = await listSources(db);
  const chosen = opts.sourceKey ? all_.filter((s) => s.key === opts.sourceKey) : opts.programId ? all_.filter((s) => s.programId === opts.programId) : all_;
  if (!chosen.length) throw new Error("That program has no sheet connected");
  const crossCheck = all_.length > 1;

  const results: SourceResult[] = [];
  for (const source of chosen) {
    try {
      results.push(await runOneSource(db, source, opts, crossCheck));
    } catch (e) {
      if (chosen.length === 1) throw e;
      results.push({ key: source.key, programId: source.programId, label: source.label, ok: false, runId: null, counts: EMPTY_COUNTS, fatal: [], missingWritebackColumns: [], error: (e as Error).message });
    }
  }

  // The vendor's signals come in on the same schedule, after the original sheet. A problem there never fails the sync.
  if (!dryRun && results.find((r) => r.key === "primary")?.ok) {
    const io = await googleFeedIO().catch(() => null);
    if (io) await ingestVendorSignals(db, io).then((res) => { if (!res.ok) console.error("Vendor signals:", res.error); }).catch((e) => console.error("Vendor signals:", e));
  }

  const first = results[0];
  return {
    ok: results.every((r) => r.ok), dryRun, runId: first.runId, counts: first.counts, fatal: results.flatMap((r) => r.fatal),
    missingWritebackColumns: first.missingWritebackColumns, error: results.find((r) => r.error)?.error, sources: results,
  };
}
