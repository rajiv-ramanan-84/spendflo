import { describe, expect, it } from "vitest";
import { buildHome, SHOW_NEEDS, workLevel, type HomeInputs } from "@/lib/home/model";

const empty: HomeInputs = {
  scope: "mine", replies: [], urgent: [], signalCards: [], stalled: [], owners: [], draftCampaigns: 0,
  send: { ready: 0, warn: 0, full: 0, paused: 0 }, pulse: { sent: 0, replies: 0, positive: 0, meetings: 0, days: 7 }, health: [],
};
const reply = (id: string, classification: string | null, state = "pending") => ({ id, state, classification, accountId: `a-${id}`, accountName: `Acme ${id}`, contactName: `Person ${id}`, summary: "Sounds interested" });

describe("the Needs you now list", () => {
  it("is empty, and the whole page reads all clear, when nothing needs anyone", () => {
    const m = buildHome(empty);
    expect(m.needsYou).toEqual([]);
    expect(m.allClear).toBe(true);
  });

  it("puts positive replies first, one by one, ahead of hot accounts and stalled campaigns", () => {
    const m = buildHome({
      ...empty,
      replies: [reply("1", "objection"), reply("2", "positive")],
      urgent: [{ id: "u1", name: "Hot Co", level: "super_hot", startBy: "2026-11-20", play: "A1" }],
      stalled: [{ campaignId: "c1", accountId: "a9", accountName: "Slow Co", reason: "Overdue since 2026-11-10", repliesWaiting: 0, overdue: 4 }],
    });
    expect(m.needsYou.map((n) => n.kind)).toEqual(["positive_reply", "replies", "urgent", "stalled"]);
    expect(m.needsYou[0].title).toContain("Person 2");
    expect(m.needsYou[0].href).toContain("/accounts/a-2");
  });

  it("groups the ordinary replies into one line, so a warm lead is never lost in a count", () => {
    const m = buildHome({ ...empty, replies: [reply("1", "neutral"), reply("2", "not_now"), reply("3", "positive")] });
    expect(m.needsYou.filter((n) => n.kind === "replies")).toHaveLength(1);
    expect(m.needsYou.find((n) => n.kind === "replies")!.title).toMatch(/^2 replies/);
    expect(m.needsYou.filter((n) => n.kind === "positive_reply")).toHaveLength(1);
  });

  it("ignores replies that have already been dealt with", () => {
    expect(buildHome({ ...empty, replies: [reply("1", "positive", "dismissed")] }).needsYou).toEqual([]);
  });

  it("orders hot accounts super hot first, then by the date they must start", () => {
    const m = buildHome({ ...empty, urgent: [
      { id: "h2", name: "Hot B", level: "hot", startBy: "2026-11-19", play: null },
      { id: "s2", name: "Super B", level: "super_hot", startBy: "2026-11-21", play: null },
      { id: "s1", name: "Super A", level: "super_hot", startBy: "2026-11-20", play: null },
    ] });
    expect(m.needsYou.map((n) => n.title.split(" should")[0])).toEqual(["Super A", "Super B", "Hot B"]);
  });

  it("caps long lists and says how many more there are", () => {
    const stalled = Array.from({ length: 12 }, (_, i) => ({ campaignId: `c${i}`, accountId: `a${i}`, accountName: `Co ${i}`, reason: "x", repliesWaiting: 0, overdue: i }));
    const m = buildHome({ ...empty, replies: Array.from({ length: 9 }, (_, i) => reply(String(i), "positive")), stalled });
    expect(m.needsYou).toHaveLength(SHOW_NEEDS);
    expect(m.needsTotal).toBeGreaterThan(SHOW_NEEDS);
    expect(m.needsYou.every((n) => n.kind === "positive_reply" || n.kind === "stalled")).toBe(true);
    // Positive replies are never pushed off the list by stalled campaigns.
    expect(m.needsYou.filter((n) => n.kind === "positive_reply")).toHaveLength(8);
  });

  it("is not all clear when only an email is waiting, or only an inbox is paused, or only health is red", () => {
    expect(buildHome({ ...empty, send: { ready: 3, warn: 0, full: 0, paused: 0 } }).allClear).toBe(false);
    expect(buildHome({ ...empty, send: { ready: 0, warn: 0, full: 0, paused: 1 } }).allClear).toBe(false);
    expect(buildHome({ ...empty, health: [{ id: "sync", label: "Sheet sync", detail: null, href: "/settings", tone: "bad" }] }).allClear).toBe(false);
  });
});

describe("workload", () => {
  it("colours by what is overdue, not by today's normal load", () => {
    expect(workLevel(0)).toBe("ok");
    expect(workLevel(2)).toBe("ok");
    expect(workLevel(3)).toBe("warn");
    expect(workLevel(10)).toBe("bad");
  });
  it("lists the most stretched first and leaves out people with nothing on", () => {
    const m = buildHome({ ...empty, owners: [
      { userId: "a", name: "Ana", dueToday: 5, overdue: 0, replies: 0 },
      { userId: "b", name: "Ben", dueToday: 2, overdue: 11, replies: 1 },
      { userId: "c", name: "Cy", dueToday: 0, overdue: 0, replies: 0 },
    ] });
    expect(m.workload.map((w) => w.name)).toEqual(["Ben", "Ana"]);
    expect(m.workload[0].level).toBe("bad");
  });
});
