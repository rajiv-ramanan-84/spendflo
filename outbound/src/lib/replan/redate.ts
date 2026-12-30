import { addDays, type IsoDate } from "@/lib/calendar/dates";
import { addWorkingDays, nextValidDate, workingDaysBetween, type CalendarContext, type DateScope } from "@/lib/calendar/working-calendar";
import { scheduleTouches, type Caps, type MoveReason, type Touch } from "@/lib/caps/schedule";

/**
 * Re-date: move open steps so a campaign starts on or after a date, keeping the order, the spacing and the copy.
 * Pure, so the preview, the apply, the pause/resume and the chat all use the same rules and the same tests.
 *
 * What it will not do:
 * - move anything that already happened (only open steps come in)
 * - pull a campaign earlier unless asked (a campaign already starting after the date is left alone)
 * - touch people who replied or are on do-not-contact
 * - break the sending rules: one touch per person a day, per-person daily limit, weekly limits (the shared scheduler)
 */

export const BLAST_LIMIT = 200;
export const UNDO_HOURS = 24;

export type RStep = {
  id: string;
  campaignId: string;
  trackId: string;
  contactId: string;
  accountId: string;
  /** Falls back to the campaign owner in the loader. */
  assigneeId: string;
  channel: string;
  sequenceNo: number;
  dueDate: IsoDate | null;
  /** 'queued' is pulled back out of the send queue; 'sending' is left alone. */
  sendState: string | null;
  country?: string | null;
  /** Subject and body, for the stale-wording check. */
  text?: string | null;
};

export type SkipReason = "replied" | "dnc" | "paused_track";

export type StartRule = { kind: "from" | "after"; date: IsoDate };

export type ReplanInput = {
  steps: readonly RStep[];
  /** People who are left alone, with why. */
  skip: ReadonlyMap<string, SkipReason>;
  start: StartRule;
  today: IsoDate;
  /** Allow a campaign that starts after the date to be pulled earlier. Off unless the person asks. */
  allowEarlier?: boolean;
  /** Other scheduled work the new dates must not collide with: out-of-scope open steps and this week's sent touches. */
  existing: readonly Touch[];
  caps: Caps;
  ctx: CalendarContext;
  blastLimit?: number;
  /** Scope of the request, for the second-confirmation rule. */
  scope: "account" | "person" | "program";
};

export type Move = {
  stepId: string;
  campaignId: string;
  accountId: string;
  contactId: string;
  assigneeId: string;
  channel: string;
  from: IsoDate;
  to: IsoDate;
  /** Set when the sending rules pushed it later than its natural spot. */
  heldBy: MoveReason[];
  pullFromQueue: boolean;
};

export type StaleHit = { stepId: string; phrase: string };

export type ReplanPlan = {
  ok: boolean;
  /** Reasons it cannot run at all. */
  errors: string[];
  /** Things to read before approving. */
  warnings: string[];
  startDate: IsoDate;
  moves: Move[];
  summary: {
    steps: number;
    accounts: number;
    people: number;
    firstDate: IsoDate | null;
    lastDate: IsoDate | null;
    workingDays: number;
    /** Most steps one person has on one day after the move. */
    peakPerPersonDay: number;
    heldByLimits: number;
    pullFromQueue: number;
    unchanged: number;
  };
  left: { replied: number; dnc: number; pausedTrack: number; waitingOnTrigger: number; beingSent: number; alreadyLater: number };
  stale: StaleHit[];
  needsSecondConfirm: boolean;
};

/** "Post 2 Jan" means the next working day after it. "From 5 Jan" means that day, or the next working one. */
export function resolveStart(rule: StartRule, ctx: CalendarContext): IsoDate {
  return rule.kind === "after" ? nextValidDate(addDays(rule.date, 1), {}, ctx) : nextValidDate(rule.date, {}, ctx);
}

/** Wording that goes wrong when a date moves. Plain words, so a person can see why it was flagged. */
const STALE = /\b(this week|next week|last week|this month|next month|last month|this quarter|next quarter|last quarter|q[1-4]|end of (?:the )?(?:week|month|quarter|year)|by (?:monday|tuesday|wednesday|thursday|friday)|tomorrow|yesterday|today|tonight|(?:this|next|last) (?:monday|tuesday|wednesday|thursday|friday)|before the holidays|after the holidays|new year)\b/i;

export function staleWording(text: string | null | undefined): string | null {
  const m = text ? STALE.exec(text) : null;
  return m ? m[0].toLowerCase() : null;
}

const scopeOf = (s: RStep): DateScope => ({ country: s.country, assigneeId: s.assigneeId });

export function planRedate(i: ReplanInput): ReplanPlan {
  const blast = i.blastLimit ?? BLAST_LIMIT;
  const errors: string[] = [];
  const warnings: string[] = [];
  const left = { replied: 0, dnc: 0, pausedTrack: 0, waitingOnTrigger: 0, beingSent: 0, alreadyLater: 0 };
  const empty = (startDate: IsoDate): ReplanPlan => ({
    ok: false, errors, warnings, startDate, moves: [], stale: [], left, needsSecondConfirm: false,
    summary: { steps: 0, accounts: 0, people: 0, firstDate: null, lastDate: null, workingDays: 0, peakPerPersonDay: 0, heldByLimits: 0, pullFromQueue: 0, unchanged: 0 },
  });

  const startDate = resolveStart(i.start, i.ctx);
  if (startDate < i.today) {
    errors.push(`${startDate} is in the past. Pick a date from today (${i.today}) on.`);
    return empty(startDate);
  }

  // 1. Who is in play.
  const live: RStep[] = [];
  for (const s of i.steps) {
    const why = i.skip.get(s.contactId);
    if (why) { if (why === "replied") left.replied++; else if (why === "dnc") left.dnc++; else left.pausedTrack++; continue; }
    if (!s.dueDate) { left.waitingOnTrigger++; continue; }
    if (s.sendState === "sending") { left.beingSent++; continue; }
    live.push(s);
  }

  // 2. How far each campaign moves: its earliest open step lands on the start date, everything keeps its spacing.
  const earliest = new Map<string, IsoDate>();
  for (const s of live) { const e = earliest.get(s.campaignId); if (!e || s.dueDate! < e) earliest.set(s.campaignId, s.dueDate!); }
  const moving: RStep[] = [];
  const stays = new Set<string>();
  for (const [cid, e] of earliest) {
    if (e >= startDate && !i.allowEarlier) { stays.add(cid); left.alreadyLater += live.filter((s) => s.campaignId === cid).length; continue; }
    moving.push(...live.filter((s) => s.campaignId === cid));
  }
  const ideal = new Map<string, IsoDate>();
  for (const s of moving) {
    const e = earliest.get(s.campaignId)!;
    ideal.set(s.id, addWorkingDays(startDate, workingDaysBetween(e, s.dueDate!, {}, i.ctx), scopeOf(s), i.ctx));
  }

  // 3. Place wave by wave (first open step of every person, then the second, ...) so the order inside a person never flips.
  const byTrack = new Map<string, RStep[]>();
  for (const s of moving) byTrack.set(s.trackId, [...(byTrack.get(s.trackId) ?? []), s]);
  for (const list of byTrack.values()) list.sort((a, b) => a.sequenceNo - b.sequenceNo);
  const waves = Math.max(0, ...[...byTrack.values()].map((l) => l.length));
  const placed = new Map<string, { date: IsoDate; held: MoveReason[] }>();
  const lastOnTrack = new Map<string, IsoDate>();
  const existing: Touch[] = [...i.existing];
  for (let k = 0; k < waves; k++) {
    const wave: RStep[] = [];
    for (const list of byTrack.values()) if (list[k]) wave.push(list[k]);
    const touches: Touch[] = wave.map((s) => {
      let date = ideal.get(s.id)!;
      const prev = lastOnTrack.get(s.trackId);
      if (prev && date <= prev) date = addWorkingDays(prev, 1, scopeOf(s), i.ctx);
      return { key: s.id, date, contactId: s.contactId, accountId: s.accountId, assigneeId: s.assigneeId, channel: s.channel, country: s.country };
    });
    const { scheduled, warnings: capWarnings } = scheduleTouches(touches, existing, i.caps, i.ctx);
    for (const t of scheduled) {
      const step = wave.find((s) => s.id === t.key)!;
      placed.set(t.key, { date: t.date, held: t.reasons });
      lastOnTrack.set(step.trackId, t.date);
      existing.push(t);
    }
    for (const w of capWarnings) warnings.push(`A person would send ${w.connects} LinkedIn invites in the week of ${w.week}, close to the limit of ${w.cap}.`);
  }

  // 4. The moves, and the facts a person needs before saying yes.
  const moves: Move[] = [];
  let unchanged = 0;
  for (const s of moving) {
    const p = placed.get(s.id)!;
    if (p.date === s.dueDate) { unchanged++; continue; }
    moves.push({ stepId: s.id, campaignId: s.campaignId, accountId: s.accountId, contactId: s.contactId, assigneeId: s.assigneeId, channel: s.channel, from: s.dueDate!, to: p.date, heldBy: p.held, pullFromQueue: s.sendState === "queued" });
  }
  moves.sort((a, b) => a.to.localeCompare(b.to) || a.stepId.localeCompare(b.stepId));

  const perDay = new Map<string, number>();
  for (const m of moves) perDay.set(`${m.assigneeId}|${m.to}`, (perDay.get(`${m.assigneeId}|${m.to}`) ?? 0) + 1);
  const dates = moves.map((m) => m.to).sort();
  const firstDate = dates[0] ?? null;
  const lastDate = dates[dates.length - 1] ?? null;
  const stale: StaleHit[] = [];
  const movedIds = new Set(moves.map((m) => m.stepId));
  for (const s of moving) { if (!movedIds.has(s.id)) continue; const phrase = staleWording(s.text); if (phrase) stale.push({ stepId: s.id, phrase }); }

  const summary: ReplanPlan["summary"] = {
    steps: moves.length,
    accounts: new Set(moves.map((m) => m.accountId)).size,
    people: new Set(moves.map((m) => m.contactId)).size,
    firstDate, lastDate,
    workingDays: firstDate && lastDate ? workingDaysBetween(firstDate, addDays(lastDate, 1), {}, i.ctx) : 0,
    peakPerPersonDay: Math.max(0, ...perDay.values()),
    heldByLimits: moves.filter((m) => m.heldBy.length).length,
    pullFromQueue: moves.filter((m) => m.pullFromQueue).length,
    unchanged,
  };

  if (!moves.length) errors.push(left.alreadyLater ? "Everything in this scope already starts on or after that date, so nothing needs to move." : "There is nothing to move: no open steps with a date in this scope.");
  if (stale.length) warnings.push(`${stale.length} ${stale.length === 1 ? "step has" : "steps have"} wording tied to a date (for example "${stale[0].phrase}"). Read ${stale.length === 1 ? "it" : "them"} before ${stale.length === 1 ? "it sends" : "they send"}.`);
  if (summary.pullFromQueue) warnings.push(`${summary.pullFromQueue} queued ${summary.pullFromQueue === 1 ? "email comes" : "emails come"} back out of the send queue.`);
  if (left.beingSent) warnings.push(`${left.beingSent} ${left.beingSent === 1 ? "step is" : "steps are"} being sent right now and stays where it is.`);

  return {
    ok: errors.length === 0, errors, warnings, startDate, moves, summary, left, stale,
    needsSecondConfirm: summary.steps > blast || i.scope === "program",
  };
}

/** One line a person can read before pressing approve. */
export function describePlan(p: ReplanPlan, what: string): string {
  if (!p.ok) return p.errors[0] ?? "Nothing to change.";
  const s = p.summary;
  const parts = [
    `${what}: ${s.steps} ${s.steps === 1 ? "step" : "steps"} across ${s.accounts} ${s.accounts === 1 ? "account" : "accounts"} and ${s.people} ${s.people === 1 ? "person" : "people"} move.`,
    `First step lands ${p.summary.firstDate}, last ${p.summary.lastDate}, over ${s.workingDays} working ${s.workingDays === 1 ? "day" : "days"}.`,
  ];
  if (s.heldByLimits) parts.push(`${s.heldByLimits} held back a day or more by sending limits.`);
  const l = p.left;
  const left = [l.replied && `${l.replied} from people who replied`, l.dnc && `${l.dnc} on do-not-contact`, l.waitingOnTrigger && `${l.waitingOnTrigger} waiting on a trigger`, l.alreadyLater && `${l.alreadyLater} already later than that date`].filter(Boolean);
  if (left.length) parts.push(`Left alone: ${left.join(", ")}.`);
  return parts.join(" ");
}

export type UndoRow = { id: string; due_date: string | null; scheduled_date: string | null; status: string; moved_from_date: string | null; moved_reason: string | null; appliedDate: string };
export type CurrentStep = { id: string; due_date: string | null; status: string };

/** Undo only puts back what is still exactly as the replan left it. A step that was done, moved again or closed since stays as it is. */
export function undoPlan(snapshot: readonly UndoRow[], current: readonly CurrentStep[]): { restore: UndoRow[]; skipped: Array<{ id: string; why: "closed" | "moved_since" | "gone" }> } {
  const now = new Map(current.map((c) => [c.id, c]));
  const restore: UndoRow[] = [];
  const skipped: Array<{ id: string; why: "closed" | "moved_since" | "gone" }> = [];
  for (const row of snapshot) {
    const c = now.get(row.id);
    if (!c) skipped.push({ id: row.id, why: "gone" });
    else if (!["upcoming", "due", "overdue"].includes(c.status)) skipped.push({ id: row.id, why: "closed" });
    else if (c.due_date !== row.appliedDate) skipped.push({ id: row.id, why: "moved_since" });
    else restore.push(row);
  }
  return { restore, skipped };
}
