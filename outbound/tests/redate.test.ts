import { describe, expect, it } from "vitest";
import { BLAST_LIMIT, describePlan, planRedate, resolveStart, staleWording, undoPlan, type RStep, type ReplanInput } from "@/lib/replan/redate";
import { DEFAULT_CAPS } from "@/lib/caps/schedule";
import type { CalendarContext } from "@/lib/calendar/working-calendar";
import { dayOfWeek } from "@/lib/calendar/dates";

// 1 Jan 2027 is a Friday and a US holiday. 2 and 3 Jan are the weekend. 4 Jan is a Monday.
const ctx = (extra: string[] = []): CalendarContext => ({ prospectHolidays: () => new Set(["2027-01-01", ...extra]), teamHolidays: new Set(["2027-01-01", ...extra]), outOfOffice: new Map(), quietPeriods: [] });
const TODAY = "2026-12-28";
let n = 0;
const step = (o: Partial<RStep> & { dueDate: string | null }): RStep => ({
  id: `s${++n}`, campaignId: "c1", trackId: "t1", contactId: "p1", accountId: "a1", assigneeId: "u1", channel: "email", sequenceNo: 1, sendState: null, country: "US", text: null, ...o,
});
const run = (steps: RStep[], o: Partial<ReplanInput> = {}) =>
  planRedate({ steps, skip: new Map(), start: { kind: "after", date: "2027-01-02" }, today: TODAY, existing: [], caps: DEFAULT_CAPS, ctx: ctx(), scope: "account", ...o });
const to = (p: ReturnType<typeof run>, id: string) => p.moves.find((m) => m.stepId === id)?.to;

describe("start date", () => {
  it("reads 'post 2 Jan' as the next working day after it, never a weekend", () => {
    const d = resolveStart({ kind: "after", date: "2027-01-02" }, ctx());
    expect(d).toBe("2027-01-04");
    expect(dayOfWeek(d)).toBe(1);
  });
  it("'from 1 Jan' skips the holiday and the weekend", () => {
    expect(resolveStart({ kind: "from", date: "2027-01-01" }, ctx())).toBe("2027-01-04");
  });
  it("refuses a date in the past and says so", () => {
    const p = run([step({ dueDate: "2026-12-30" })], { start: { kind: "from", date: "2026-12-20" } });
    expect(p.ok).toBe(false);
    expect(p.errors[0]).toMatch(/in the past/);
    expect(p.moves).toEqual([]);
  });
});

describe("moving a campaign", () => {
  it("lands the first step on the start date and keeps the spacing between steps", () => {
    // Steps 0, +2 and +5 working days after 29 Dec.
    const a = step({ dueDate: "2026-12-29", sequenceNo: 1 });
    const b = step({ dueDate: "2026-12-31", sequenceNo: 2 });
    const c = step({ dueDate: "2027-01-06", sequenceNo: 3 });
    const p = run([a, b, c]);
    expect(p.ok).toBe(true);
    expect(to(p, a.id)).toBe("2027-01-04");
    expect(to(p, b.id)).toBe("2027-01-06"); // +2 working days, same as before
    expect(to(p, c.id)).toBe("2027-01-11"); // +5 (1 Jan holiday already behind us)
  });

  it("never puts a step on a weekend or holiday", () => {
    const steps = [0, 1, 2, 3, 4, 5, 6].map((k) => step({ dueDate: ["2026-12-29", "2026-12-30", "2026-12-31", "2027-01-04", "2027-01-05", "2027-01-06", "2027-01-07"][k], sequenceNo: k + 1 }));
    const p = run(steps, { ctx: ctx(["2027-01-12"]) });
    for (const m of p.moves) { expect([0, 6]).not.toContain(dayOfWeek(m.to)); expect(m.to).not.toBe("2027-01-01"); expect(m.to).not.toBe("2027-01-12"); }
  });

  it("keeps the order inside a person even when limits push an early step later", () => {
    // 30 people all want 4 Jan with the same sender: the daily limit pushes some, but each person's steps stay in order.
    const steps: RStep[] = [];
    for (let k = 0; k < 30; k++) {
      steps.push(step({ contactId: `p${k}`, trackId: `t${k}`, campaignId: `c${k}`, accountId: `a${k}`, dueDate: "2026-12-29", sequenceNo: 1 }));
      steps.push(step({ contactId: `p${k}`, trackId: `t${k}`, campaignId: `c${k}`, accountId: `a${k}`, dueDate: "2026-12-30", sequenceNo: 2 }));
    }
    const p = run(steps, { scope: "program" });
    const byTrack = new Map<string, string[]>();
    for (const m of p.moves) byTrack.set(m.contactId, [...(byTrack.get(m.contactId) ?? []), m.to]);
    for (const dates of byTrack.values()) expect(dates[0] < dates[1]).toBe(true);
  });

  it("respects the per-person daily limit and says how many were held back", () => {
    const steps = Array.from({ length: 40 }, (_, k) => step({ contactId: `p${k}`, trackId: `t${k}`, campaignId: `c${k}`, accountId: `a${k}`, dueDate: "2026-12-29" }));
    const p = run(steps, { scope: "program", caps: { ...DEFAULT_CAPS, steps_per_person_per_day: 25 } });
    expect(p.summary.peakPerPersonDay).toBeLessThanOrEqual(25);
    expect(p.summary.heldByLimits).toBe(15);
    expect(p.summary.lastDate! > p.summary.firstDate!).toBe(true);
  });

  it("does not collide with work already booked by others", () => {
    const booked = Array.from({ length: 25 }, (_, k) => ({ key: `x${k}`, date: "2027-01-04", contactId: `o${k}`, accountId: `oa${k}`, assigneeId: "u1", channel: "email" }));
    const a = step({ dueDate: "2026-12-29" });
    const p = run([a], { existing: booked });
    expect(to(p, a.id)).toBe("2027-01-05");
    expect(p.moves[0].heldBy).toContain("assignee_daily_cap");
  });
});

describe("what is never touched", () => {
  it("does not pull a campaign earlier unless asked", () => {
    const later = step({ dueDate: "2027-01-20" });
    const p = run([later]);
    expect(p.ok).toBe(false);
    expect(p.left.alreadyLater).toBe(1);
    expect(p.errors[0]).toMatch(/already starts on or after/);
    const pulled = run([later], { allowEarlier: true });
    expect(to(pulled, later.id)).toBe("2027-01-04");
  });

  it("leaves people who replied or are on do-not-contact alone and counts them", () => {
    const a = step({ contactId: "p1", dueDate: "2026-12-29" });
    const b = step({ contactId: "p2", trackId: "t2", dueDate: "2026-12-29" });
    const c = step({ contactId: "p3", trackId: "t3", dueDate: "2026-12-29" });
    const p = run([a, b, c], { skip: new Map([["p2", "replied"], ["p3", "dnc"]]) });
    expect(p.moves.map((m) => m.stepId)).toEqual([a.id]);
    expect(p.left).toMatchObject({ replied: 1, dnc: 1 });
  });

  it("leaves a step being sent right now, and a track still waiting on a trigger", () => {
    const sending = step({ dueDate: "2026-12-29", sendState: "sending", sequenceNo: 1 });
    const waiting = step({ trackId: "t2", contactId: "p2", dueDate: null });
    const ok = step({ trackId: "t3", contactId: "p3", dueDate: "2026-12-29" });
    const p = run([sending, waiting, ok]);
    expect(p.moves.map((m) => m.stepId)).toEqual([ok.id]);
    expect(p.left).toMatchObject({ beingSent: 1, waitingOnTrigger: 1 });
    expect(p.warnings.join(" ")).toMatch(/being sent right now/);
  });

  it("takes queued emails back out of the send queue and warns", () => {
    const q = step({ dueDate: "2026-12-29", sendState: "queued" });
    const p = run([q]);
    expect(p.moves[0].pullFromQueue).toBe(true);
    expect(p.summary.pullFromQueue).toBe(1);
    expect(p.warnings.join(" ")).toMatch(/back out of the send queue/);
  });
});

describe("warnings and confirmations", () => {
  it("flags wording tied to a date", () => {
    expect(staleWording("Following up on my note from last week")).toBe("last week");
    expect(staleWording("Happy to chat Q4 priorities")).toBe("q4");
    expect(staleWording("Would a 20 minute call help?")).toBeNull();
    const a = step({ dueDate: "2026-12-29", text: "Quick note before the end of the quarter" });
    const p = run([a]);
    expect(p.stale).toEqual([{ stepId: a.id, phrase: "end of the quarter" }]);
    expect(p.warnings.join(" ")).toMatch(/wording tied to a date/);
  });

  it("asks twice for a big change and for any whole-program change", () => {
    const many = Array.from({ length: BLAST_LIMIT + 1 }, (_, k) => step({ contactId: `p${k}`, trackId: `t${k}`, campaignId: `c${k}`, accountId: `a${k}`, assigneeId: `u${k % 20}`, dueDate: "2026-12-29" }));
    expect(run(many, { scope: "account" }).needsSecondConfirm).toBe(true);
    expect(run([step({ dueDate: "2026-12-29" })], { scope: "account" }).needsSecondConfirm).toBe(false);
    expect(run([step({ dueDate: "2026-12-29" })], { scope: "program" }).needsSecondConfirm).toBe(true);
  });

  it("describes the change in one readable paragraph", () => {
    const p = run([step({ dueDate: "2026-12-29" }), step({ contactId: "p9", trackId: "t9", dueDate: "2026-12-29" })], { skip: new Map() });
    const text = describePlan(p, "Replan Acme after 2 Jan");
    expect(text).toContain("2 steps across 1 account and 2 people move");
    expect(text).toContain("2027-01-04");
  });
});

describe("undo", () => {
  const snap = [
    { id: "s1", due_date: "2026-12-29", scheduled_date: "2026-12-29", status: "due", moved_from_date: null, moved_reason: null, appliedDate: "2027-01-04" },
    { id: "s2", due_date: "2026-12-30", scheduled_date: "2026-12-30", status: "due", moved_from_date: null, moved_reason: null, appliedDate: "2027-01-05" },
    { id: "s3", due_date: "2026-12-31", scheduled_date: "2026-12-31", status: "due", moved_from_date: null, moved_reason: null, appliedDate: "2027-01-06" },
    { id: "s4", due_date: "2027-01-02", scheduled_date: null, status: "due", moved_from_date: null, moved_reason: null, appliedDate: "2027-01-07" },
  ];
  it("puts back only what is still as the replan left it", () => {
    const r = undoPlan(snap, [
      { id: "s1", due_date: "2027-01-04", status: "upcoming" },
      { id: "s2", due_date: "2027-01-05", status: "done" },
      { id: "s3", due_date: "2027-01-08", status: "upcoming" },
    ]);
    expect(r.restore.map((x) => x.id)).toEqual(["s1"]);
    expect(r.skipped).toEqual([{ id: "s2", why: "closed" }, { id: "s3", why: "moved_since" }, { id: "s4", why: "gone" }]);
  });
});
