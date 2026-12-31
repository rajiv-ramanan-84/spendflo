import "server-only";
import { playbookContextForProgram } from "./playbook";
import type { SupabaseClient } from "@supabase/supabase-js";
import { addDays, type IsoDate } from "@/lib/calendar/dates";
import { computeMetrics } from "@/lib/metrics/compute";
import { loadMetricsSnapshot } from "@/lib/metrics/load";
import { buildProgramDashboard, type Targets } from "./dashboard";
import { getProgramSource } from "./source";
import { getProgram, listPrograms, type Program } from "./service";

/** Account ids per program, read in pages. */
async function accountsByProgram(db: SupabaseClient): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>();
  for (let from = 0; ; from += 1000) {
    const { data } = await db.from("accounts").select("id, program_id").is("deleted_at", null).order("id").range(from, from + 999);
    for (const a of data ?? []) {
      if (!a.program_id) continue;
      if (!out.has(a.program_id as string)) out.set(a.program_id as string, new Set());
      out.get(a.program_id as string)!.add(a.id as string);
    }
    if (!data || data.length < 1000) return out;
  }
}

/** The program's start and end dates. Quietly empty until the database has the columns. */
async function windowOf(db: SupabaseClient, ids: string[]): Promise<Map<string, { startsOn: IsoDate | null; endsOn: IsoDate | null }>> {
  const { data, error } = await db.from("programs").select("id, starts_on, ends_on").in("id", ids);
  const m = new Map<string, { startsOn: IsoDate | null; endsOn: IsoDate | null }>();
  if (!error) for (const r of data ?? []) m.set(r.id as string, { startsOn: (r.starts_on as string | null) ?? null, endsOn: (r.ends_on as string | null) ?? null });
  return m;
}

export type ProgramView = Awaited<ReturnType<typeof loadProgramDashboard>>;

export async function loadProgramDashboard(db: SupabaseClient, programId: string, today: IsoDate, now: Date) {
  const program = await getProgram(db, programId);
  const [byProgram, win, source, { data: owner }] = await Promise.all([
    accountsByProgram(db), windowOf(db, [programId]), getProgramSource(db, programId),
    program.owner_id ? db.from("users").select("name").eq("id", program.owner_id).maybeSingle() : Promise.resolve({ data: null }),
  ]);
  const w = win.get(programId) ?? { startsOn: null, endsOn: null };
  const from = w.startsOn && w.startsOn <= today ? w.startsOn : addDays(today, -90);
  const snap = await loadMetricsSnapshot(db, `${addDays(from, -30)}T00:00:00Z`);
  const model = buildProgramDashboard(snap, { accountIds: byProgram.get(programId) ?? new Set(), targets: (program.targets ?? {}) as Targets, ...w, today, now, winLabel: await winLabelOf(db, programId) });

  // Sheet health: this sheet's open data quality items, and how many are about the same company or person being in two programs.
  const key = source?.idCode ?? "primary";
  const dq = await db.from("data_quality_issues").select("issue_type").eq("status", "open").eq("source_key", key);
  const issues = dq.error ? null : (dq.data ?? []);
  return {
    program, model, startsOn: w.startsOn, endsOn: w.endsOn, ownerName: (owner?.name as string | undefined) ?? null, source,
    sheet: {
      key, open: issues ? issues.length : null,
      overlaps: issues ? issues.filter((i) => i.issue_type === "account_in_other_program" || i.issue_type === "person_in_other_program").length : 0,
    },
  };
}

export type ProgramRow = { program: Program; accounts: number; live: number; penetration: number; replies: number; meetings: number; stalled: number; onTime: number };

/** Every program side by side, over the same last 30 days so the numbers compare. */
export async function loadProgramsOverview(db: SupabaseClient, today: IsoDate, now: Date): Promise<ProgramRow[]> {
  const [programs, byProgram] = await Promise.all([listPrograms(db), accountsByProgram(db)]);
  const from = addDays(today, -30);
  const snap = await loadMetricsSnapshot(db, `${addDays(from, -30)}T00:00:00Z`);
  return programs.map((program) => {
    const m = computeMetrics(snap, { from, today, now, accountIds: byProgram.get(program.id) ?? new Set() });
    return { program, accounts: m.kpis.assigned, live: m.kpis.live, penetration: m.kpis.penetration, replies: m.kpis.replies, meetings: m.kpis.meetings, stalled: m.stalled.length, onTime: m.kpis.onTime };
  });
}

/** The program's own name for a win, when it has one configured. */
async function winLabelOf(db: SupabaseClient, programId: string): Promise<string | null> {
  try {
    const { config, mode } = await playbookContextForProgram(db, programId);
    return mode === "own" ? config?.winLabel ?? null : null;
  } catch {
    return null;
  }
}
