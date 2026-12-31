import { addDays, type IsoDate } from "@/lib/calendar/dates";
import { computeMetrics, type Metrics, type Snapshot } from "@/lib/metrics/compute";

/**
 * The numbers behind a program's dashboard. Pure: a snapshot and the program's targets in, everything on the page out.
 * It reuses the Command Center maths (computeMetrics) limited to the program's accounts, so the two always agree.
 */

export type Targets = { launched?: number; penetration?: number; replies?: number; meetings?: number };
export const TARGET_KEYS = ["launched", "penetration", "replies", "meetings"] as const;
export type GoalKey = (typeof TARGET_KEYS)[number];

export type PaceState = "no_target" | "not_started" | "ahead" | "on_track" | "behind" | "ended_hit" | "ended_missed";
export type Pace = { state: PaceState; expected: number | null };

const DAY = 864e5;
const days = (a: IsoDate, b: IsoDate) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);

/**
 * Where a number should be today if it grows evenly from the start date to the end date.
 * Ahead is 10% over that line, behind is 10% under it. Before the start nothing is due; after the end it is hit or missed.
 */
export function paceOf(actual: number, target: number | undefined, win: { startsOn: IsoDate | null; endsOn: IsoDate | null }, today: IsoDate): Pace {
  if (!target || target <= 0) return { state: "no_target", expected: null };
  if (!win.startsOn || !win.endsOn || win.endsOn <= win.startsOn) return { state: actual >= target ? "ended_hit" : "no_target", expected: null };
  if (today < win.startsOn) return { state: "not_started", expected: 0 };
  if (today > win.endsOn) return { state: actual >= target ? "ended_hit" : "ended_missed", expected: target };
  const expected = target * (days(win.startsOn, today) / days(win.startsOn, win.endsOn));
  if (expected < 0.5) return { state: actual > 0 ? "ahead" : "on_track", expected };
  const r = actual / expected;
  return { state: r >= 1.1 ? "ahead" : r >= 0.9 ? "on_track" : "behind", expected };
}

export type Goal = { key: GoalKey; label: string; unit: "count" | "pct"; actual: number; target: number | null; pace: Pace; ids?: string[] };
export type CutRow = { label: string; accounts: number; engaged: number; meetings: number; replies: number; penetration: number };
export type PersonaRow = { label: string; people: number; reached: number; replied: number; rate: number };
export type WeekRow = { weekStart: IsoDate; replies: number; meetings: number; done: number };

export type ProgramDashboard = {
  window: { from: IsoDate; to: IsoDate; startsOn: IsoDate | null; endsOn: IsoDate | null; elapsedPct: number | null; daysLeft: number | null };
  metrics: Metrics;
  goals: Goal[];
  weekly: WeekRow[];
  cuts: { tier: CutRow[]; play: CutRow[]; persona: PersonaRow[]; owner: CutRow[] };
  backlog: { unassigned: number; notLaunched: number; pausedCampaigns: number; stalled: number };
};

const NOT_A_REPLY = new Set(["auto_reply", "bounce"]);
const PLAY_LABEL: Record<string, string> = { super_hot: "Super hot", hot: "Hot", warm: "Warm", nurture: "Nurture", not_fit: "Not a fit" };
const PLAY_ORDER = ["super_hot", "hot", "warm", "nurture", "not_fit"];
const PERSONA_LABEL = (p: string | null | undefined) => (p ? p.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase()) : "Not set");
const pct = (n: number, d: number) => (d ? Math.round((n / d) * 100) : 0);

/** The Monday on or before a date. */
export function weekStart(iso: IsoDate): IsoDate {
  const dow = (new Date(`${iso}T00:00:00Z`).getUTCDay() + 6) % 7;
  return addDays(iso, -dow);
}

export function buildProgramDashboard(
  snap: Snapshot,
  input: { accountIds: ReadonlySet<string>; targets: Targets; startsOn: IsoDate | null; endsOn: IsoDate | null; today: IsoDate; now: Date; weeks?: number; winLabel?: string | null },
): ProgramDashboard {
  const { today, now } = input;
  // Targets count from the program's start. Without a start date, the last 90 days.
  const from = input.startsOn && input.startsOn <= today ? input.startsOn : addDays(today, -90);
  const metrics = computeMetrics(snap, { from, today, now, accountIds: input.accountIds });

  const inProg = snap.accounts.filter((a) => input.accountIds.has(a.id) && !a.archived);
  const assigned = inProg.filter((a) => a.owner_id);
  const assignedIds = new Set(assigned.map((a) => a.id));
  const engaged = new Set(metrics.funnel.find((f) => f.key === "engaged")!.ids);
  const meeting = new Set(metrics.funnel.find((f) => f.key === "meeting")!.ids);
  const repliesIn = (iso: string | null, a: IsoDate, b: IsoDate) => !!iso && iso.slice(0, 10) >= a && iso.slice(0, 10) <= b;
  const isReply = (r: Snapshot["responses"][number]) => r.state !== "dismissed" && !NOT_A_REPLY.has(r.classification ?? "");

  const replyCount = new Map<string, number>();
  for (const r of snap.responses) if (r.account_id && assignedIds.has(r.account_id) && isReply(r) && repliesIn(r.received_at, from, today)) replyCount.set(r.account_id, (replyCount.get(r.account_id) ?? 0) + 1);

  const launchedIds = new Set(snap.campaigns.filter((c) => assignedIds.has(c.account_id)).map((c) => c.account_id));
  const win = { startsOn: input.startsOn, endsOn: input.endsOn };
  const goals: Goal[] = [
    { key: "launched", label: "Accounts launched", unit: "count", actual: launchedIds.size, target: input.targets.launched ?? null, pace: paceOf(launchedIds.size, input.targets.launched, win, today), ids: [...launchedIds] },
    { key: "penetration", label: "Penetration", unit: "pct", actual: metrics.kpis.penetration, target: input.targets.penetration ?? null, pace: paceOf(metrics.kpis.penetration, input.targets.penetration, win, today) },
    { key: "replies", label: "Replies", unit: "count", actual: metrics.kpis.replies, target: input.targets.replies ?? null, pace: paceOf(metrics.kpis.replies, input.targets.replies, win, today) },
    { key: "meetings", label: input.winLabel?.trim() || "Meetings booked", unit: "count", actual: metrics.kpis.meetings, target: input.targets.meetings ?? null, pace: paceOf(metrics.kpis.meetings, input.targets.meetings, win, today) },
  ];

  const cut = (label: string, group: Array<(typeof assigned)[number]>): CutRow => ({
    label, accounts: group.length,
    engaged: group.filter((a) => engaged.has(a.id)).length,
    meetings: group.filter((a) => meeting.has(a.id)).length,
    replies: group.reduce((n, a) => n + (replyCount.get(a.id) ?? 0), 0),
    penetration: pct(group.filter((a) => engaged.has(a.id)).length, group.length),
  });
  const groupBy = (key: (a: (typeof assigned)[number]) => string) => {
    const m = new Map<string, Array<(typeof assigned)[number]>>();
    for (const a of assigned) m.set(key(a), [...(m.get(key(a)) ?? []), a]);
    return m;
  };
  const tier = [...groupBy((a) => a.tier ?? "-").entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, g]) => cut(k === "-" ? "No tier" : `Tier ${k}`, g));
  const play = [...groupBy((a) => a.play_level ?? "none").entries()]
    .sort(([a], [b]) => (PLAY_ORDER.indexOf(a) + 100) % 100 - (PLAY_ORDER.indexOf(b) + 100) % 100)
    .map(([k, g]) => cut(PLAY_LABEL[k] ?? "No play yet", g));
  const nameOf = new Map(snap.users.map((u) => [u.id, u.name]));
  const owner = [...groupBy((a) => a.owner_id!).entries()].map(([k, g]) => cut(nameOf.get(k) ?? "Someone", g)).sort((a, b) => b.accounts - a.accounts);

  // Who answers: people reached on any channel, and the ones who replied, by persona.
  const doneContacts = new Set(snap.steps.filter((x) => x.status === "done").map((x) => x.contact_id));
  const repliedContacts = new Set(snap.responses.filter((r) => r.contact_id && r.account_id && assignedIds.has(r.account_id) && isReply(r)).map((r) => r.contact_id!));
  const byPersona = new Map<string, { people: number; reached: number; replied: number }>();
  for (const c of snap.contacts) {
    if (!assignedIds.has(c.account_id)) continue;
    const key = PERSONA_LABEL(c.persona);
    const row = byPersona.get(key) ?? { people: 0, reached: 0, replied: 0 };
    row.people++;
    if (doneContacts.has(c.id)) { row.reached++; if (repliedContacts.has(c.id)) row.replied++; }
    byPersona.set(key, row);
  }
  const persona: PersonaRow[] = [...byPersona.entries()].map(([label, r]) => ({ label, ...r, rate: pct(r.replied, r.reached) })).sort((a, b) => b.reached - a.reached);

  // Eight weeks, oldest first, ending with this one.
  const weeks = input.weeks ?? 8;
  const thisWeek = weekStart(today);
  const starts = Array.from({ length: weeks }, (_, i) => addDays(thisWeek, -7 * (weeks - 1 - i)));
  const idx = (iso: string | null) => { if (!iso) return -1; const w = weekStart(iso.slice(0, 10)); return starts.indexOf(w); };
  const weekly: WeekRow[] = starts.map((w) => ({ weekStart: w, replies: 0, meetings: 0, done: 0 }));
  const campaignIds = new Set(snap.campaigns.filter((c) => input.accountIds.has(c.account_id)).map((c) => c.id));
  for (const r of snap.responses) if (r.account_id && assignedIds.has(r.account_id) && isReply(r)) { const i = idx(r.received_at); if (i >= 0) weekly[i].replies++; }
  for (const c of snap.campaigns) if (campaignIds.has(c.id) && c.status === "meeting_booked") { const i = idx(c.updated_at); if (i >= 0) weekly[i].meetings++; }
  for (const x of snap.steps) if (x.status === "done" && campaignIds.has(x.campaign_id)) { const i = idx(x.completed_at); if (i >= 0) weekly[i].done++; }

  const elapsedPct = input.startsOn && input.endsOn && input.endsOn > input.startsOn
    ? Math.max(0, Math.min(100, Math.round((days(input.startsOn, today) / days(input.startsOn, input.endsOn)) * 100))) : null;

  return {
    window: { from, to: today, startsOn: input.startsOn, endsOn: input.endsOn, elapsedPct, daysLeft: input.endsOn ? Math.max(0, days(today, input.endsOn)) : null },
    metrics, goals, weekly,
    cuts: { tier, play, persona, owner },
    backlog: {
      unassigned: inProg.length - assigned.length,
      notLaunched: assigned.length - launchedIds.size,
      pausedCampaigns: snap.campaigns.filter((c) => campaignIds.has(c.id) && c.status === "paused").length,
      stalled: metrics.stalled.length,
    },
  };
}
