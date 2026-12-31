import { describe, expect, it } from "vitest";
import type { Snapshot } from "@/lib/metrics/compute";
import { buildProgramDashboard, paceOf, weekStart } from "@/lib/programs/dashboard";

const win = { startsOn: "2027-01-01", endsOn: "2027-03-31" };

describe("pace against a target", () => {
  it("compares today with an even line from start to end", () => {
    // 90 days. Day 45 is halfway, so 10 of 20 is expected.
    expect(paceOf(10, 20, win, "2027-02-15")).toMatchObject({ state: "on_track" });
    expect(paceOf(12, 20, win, "2027-02-15")).toMatchObject({ state: "ahead" });
    expect(paceOf(7, 20, win, "2027-02-15")).toMatchObject({ state: "behind" });
  });
  it("says nothing is due before the start, and hit or missed after the end", () => {
    expect(paceOf(0, 20, win, "2026-12-30").state).toBe("not_started");
    expect(paceOf(20, 20, win, "2027-04-02").state).toBe("ended_hit");
    expect(paceOf(19, 20, win, "2027-04-02").state).toBe("ended_missed");
  });
  it("does not judge a number with no target, or on day one", () => {
    expect(paceOf(5, undefined, win, "2027-02-01").state).toBe("no_target");
    expect(paceOf(0, 20, win, "2027-01-01").state).toBe("on_track");
  });
  it("without dates, a met target still reads as hit", () => {
    expect(paceOf(20, 20, { startsOn: null, endsOn: null }, "2027-02-01").state).toBe("ended_hit");
    expect(paceOf(5, 20, { startsOn: null, endsOn: null }, "2027-02-01").state).toBe("no_target");
  });
});

describe("weeks start on Monday", () => {
  it("finds the Monday", () => {
    expect(weekStart("2027-01-03")).toBe("2026-12-28"); // a Sunday
    expect(weekStart("2026-12-28")).toBe("2026-12-28");
  });
});

const acct = (id: string, over: Record<string, unknown> = {}) => ({ id, name: id, tier: "A", segment: null, owner_id: "u1", archived: false, play_level: "hot", play: "A1", ...over });
function snap(): Snapshot {
  return {
    accounts: [acct("a1"), acct("a2", { tier: "B", play_level: "warm" }), acct("a3", { owner_id: null }), acct("other", { tier: "A" })],
    contacts: [
      { id: "p1", account_id: "a1", engagement_status: "replied", persona: "procurement" },
      { id: "p2", account_id: "a1", engagement_status: "contacted", persona: "finance" },
      { id: "p3", account_id: "a2", engagement_status: "not_contacted", persona: "procurement" },
      { id: "px", account_id: "other", engagement_status: "meeting", persona: "procurement" },
    ],
    campaigns: [
      { id: "c1", account_id: "a1", owner_id: "u1", status: "active", updated_at: "2027-02-10T00:00:00Z" },
      { id: "c3", account_id: "other", owner_id: "u1", status: "meeting_booked", updated_at: "2027-02-12T00:00:00Z" },
    ],
    tracks: [{ id: "t1", status: "active" }],
    steps: [
      { id: "s1", campaign_id: "c1", track_id: "t1", contact_id: "p1", assignee_id: "u1", channel: "email", status: "done", due_date: "2027-02-01", completed_at: "2027-02-01T10:00:00Z", completed_by: "u1" },
      { id: "s2", campaign_id: "c1", track_id: "t1", contact_id: "p2", assignee_id: "u1", channel: "email", status: "done", due_date: "2027-02-02", completed_at: "2027-02-02T10:00:00Z", completed_by: "u1" },
    ],
    responses: [
      { id: "r1", account_id: "a1", campaign_id: "c1", contact_id: "p1", channel: "email", classification: "positive", state: "confirmed", received_at: "2027-02-08T09:00:00Z", confirmed_at: null },
      { id: "r2", account_id: "a1", campaign_id: "c1", contact_id: "p1", channel: "email", classification: "auto_reply", state: "pending", received_at: "2027-02-09T09:00:00Z", confirmed_at: null },
      { id: "rx", account_id: "other", campaign_id: "c3", contact_id: "px", channel: "email", classification: "positive", state: "confirmed", received_at: "2027-02-11T09:00:00Z", confirmed_at: null },
    ],
    versions: [],
    users: [{ id: "u1", name: "Sid" }],
  };
}
const run = () => buildProgramDashboard(snap(), { accountIds: new Set(["a1", "a2", "a3"]), targets: { replies: 4, meetings: 2, launched: 2, penetration: 50 }, startsOn: "2027-01-01", endsOn: "2027-03-31", today: "2027-02-15", now: new Date("2027-02-15T08:00:00Z") });

describe("the program dashboard", () => {
  it("counts only the program's own accounts", () => {
    const d = run();
    expect(d.metrics.kpis.assigned).toBe(2);        // a3 has no owner, "other" is another program
    expect(d.metrics.kpis.replies).toBe(1);         // the auto reply and the other program's reply do not count
    expect(d.metrics.kpis.meetings).toBe(0);        // the booked meeting belongs to the other program
    expect(d.backlog).toMatchObject({ unassigned: 1, notLaunched: 1 });
  });

  it("measures goals from the program's start and judges pace", () => {
    const d = run();
    const g = Object.fromEntries(d.goals.map((x) => [x.key, x]));
    expect(g.replies).toMatchObject({ actual: 1, target: 4 });
    expect(g.replies.pace.state).toBe("behind");     // expected 2 by mid February
    expect(g.launched).toMatchObject({ actual: 1, target: 2 });
    expect(g.penetration.actual).toBe(50);           // a1 engaged, a2 not
    expect(g.penetration.pace.state).toBe("ahead");  // expected 25 by now
    expect(g.meetings.pace.state).toBe("behind");
    expect(d.window).toMatchObject({ from: "2027-01-01", elapsedPct: 51, daysLeft: 44 });
  });

  it("cuts the same accounts by tier, play and owner, and the people by persona", () => {
    const d = run();
    expect(d.cuts.tier.map((r) => [r.label, r.accounts, r.engaged])).toEqual([["Tier A", 1, 1], ["Tier B", 1, 0]]);
    expect(d.cuts.play.map((r) => r.label)).toEqual(["Hot", "Warm"]);
    expect(d.cuts.owner[0]).toMatchObject({ label: "Sid", accounts: 2, replies: 1 });
    const proc = d.cuts.persona.find((p) => p.label === "Procurement")!;
    expect(proc).toMatchObject({ people: 2, reached: 1, replied: 1, rate: 100 });
    expect(d.cuts.persona.find((p) => p.label === "Finance")).toMatchObject({ reached: 1, replied: 0, rate: 0 });
  });

  it("builds eight weeks of trend ending this week", () => {
    const d = run();
    expect(d.weekly).toHaveLength(8);
    expect(d.weekly.at(-1)!.weekStart).toBe("2027-02-15");
    const wk = d.weekly.find((w) => w.weekStart === "2027-02-08")!;
    expect(wk.replies).toBe(1);
    const prev = d.weekly.find((w) => w.weekStart === "2027-02-01")!;
    expect(prev.done).toBe(2);
  });

  it("falls back to the last 90 days with no start date", () => {
    const d = buildProgramDashboard(snap(), { accountIds: new Set(["a1"]), targets: {}, startsOn: null, endsOn: null, today: "2027-02-15", now: new Date() });
    expect(d.window).toMatchObject({ from: "2026-11-17", elapsedPct: null });
    expect(d.goals.every((g) => g.pace.state === "no_target")).toBe(true);
  });
});
