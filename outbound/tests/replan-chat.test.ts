import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionUser } from "@/lib/auth/session";
import { DEFAULT_CAPS } from "@/lib/caps/schedule";
import { fakeDb, type Row } from "./helpers/fake-db";

vi.mock("@/lib/activity/log", () => ({ logActivity: vi.fn(async () => undefined) }));
vi.mock("@/lib/campaigns/context", () => ({
  loadPlanningContext: vi.fn(async () => ({ today: "2026-12-28", caps: DEFAULT_CAPS, ctx: { prospectHolidays: () => new Set(["2027-01-01"]), teamHolidays: new Set(["2027-01-01"]), outOfOffice: new Map(), quietPeriods: [] } })),
  loadScheduledTouches: vi.fn(async () => []),
}));
vi.mock("@/lib/agent/store", () => ({ Tracer: { attach: vi.fn(async () => null) }, loadAgentConfig: vi.fn(), monthTotals: vi.fn() }));
vi.mock("@/lib/agent/integrations", () => ({ runIntegrationTool: vi.fn() }));
vi.mock("@/lib/settings/registry", () => ({ settingById: () => undefined }));

import { REPLAN_TOOLS } from "@/lib/agent/replan-tools";
import { decideAction } from "@/lib/agent/actions";

const user = (role: SessionUser["role"], id = "u1"): SessionUser => ({ authUserId: "a", id, email: "x@x.com", name: "Sam Lee", role, avatarUrl: null });
const propose = REPLAN_TOOLS.find((t) => t.name === "propose_replan")!;

function world() {
  const mk = (id: string, contact: string, track: string, seq: number, due: string) => ({ id, campaign_id: "c1", track_id: track, contact_id: contact, assignee_id: "u1", channel: "email", sequence_no: seq, due_date: due, scheduled_date: due, status: "due", send_state: null, subject: "Hi", body: "x", deleted_at: null, moved_from_date: null, moved_reason: null });
  return {
    accounts: [
      { id: "a1", name: "Acme Corp", owner_id: "u1", program_id: "g1", deleted_at: null, archived: false },
      { id: "a2", name: "Acme Labs", owner_id: "u1", program_id: "g1", deleted_at: null, archived: false },
      { id: "a3", name: "Globex", owner_id: "u1", program_id: "g1", deleted_at: null, archived: false },
    ],
    campaigns: [{ id: "c1", account_id: "a3", owner_id: "u1", status: "active", deleted_at: null }],
    steps: [mk("s1", "p1", "t1", 1, "2026-12-29"), mk("s2", "p1", "t1", 2, "2026-12-31"), mk("s3", "p2", "t2", 1, "2026-12-29")],
    contacts: [
      { id: "p1", full_name: "Sarah Chen", account_id: "a3", country: "US", do_not_contact: false, exclude: false, deleted_at: null },
      { id: "p2", full_name: "Rae Two", account_id: "a3", country: "US", do_not_contact: false, exclude: false, deleted_at: null },
      { id: "p3", full_name: "Sarah Park", account_id: "a1", country: "US", do_not_contact: false, exclude: false, deleted_at: null },
    ],
    contact_tracks: [{ id: "t1", status: "active" }, { id: "t2", status: "active" }],
    responses: [] as Row[], replan_runs: [] as Row[], agent_actions: [] as Row[], agent_messages: [] as Row[],
    programs: [{ id: "g1", name: "CPG Pricing", status: "active", deleted_at: null }, { id: "g2", name: "CPG Legal", status: "active", deleted_at: null }],
  };
}
const ctx = (w: ReturnType<typeof world>, u = user("member")) => {
  const cards: Array<Record<string, unknown>> = [];
  return { cards, c: { db: fakeDb(w), user: u, cfg: {} as never, run: { runId: "r1", threadId: "th1", onAction: (x: Record<string, unknown>) => { cards.push(x); } } } };
};
const run = (c: unknown, input: Record<string, unknown>) => (propose.run as (c: unknown, i: unknown) => Promise<Record<string, unknown>>)(c, input);
const dueOf = (w: ReturnType<typeof world>, id: string) => w.steps.find((s) => s.id === id)!.due_date;

beforeEach(() => vi.clearAllMocks());

describe("asking the assistant to re-plan", () => {
  it("shows a preview card and changes nothing", async () => {
    const w = world();
    const { c, cards } = ctx(w);
    const r = await run(c, { scope: "account", target: "Globex", date: "2027-01-02", when: "after" });
    expect(r).toMatchObject({ proposed: true, first_step: "2027-01-04" });
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ kind: "replan", needsConfirm: false });
    expect(String(cards[0].summary)).toContain("Replan Globex");
    expect(w.agent_actions[0]).toMatchObject({ kind: "replan", status: "proposed" });
    expect(dueOf(w, "s1")).toBe("2026-12-29");
    expect(w.replan_runs).toHaveLength(0);
  });

  it("asks which one when a name fits two accounts or two people, and proposes nothing", async () => {
    const w = world();
    const a = ctx(w);
    expect(await run(a.c, { scope: "account", target: "Acme", date: "2027-01-02", when: "after" })).toMatchObject({ needs_choice: true });
    expect(String((await run(a.c, { scope: "account", target: "Acme", date: "2027-01-02", when: "after" })).question)).toContain("Acme Corp; Acme Labs");
    const p = await run(a.c, { scope: "person", target: "Sarah", date: "2027-01-02", when: "after" });
    expect(String(p.question)).toContain("Sarah Chen at Globex; Sarah Park at Acme Corp");
    expect(w.agent_actions).toHaveLength(0);
    // Naming the account settles it.
    expect(await run(a.c, { scope: "person", target: "Sarah", account: "Globex", date: "2027-01-02", when: "after" })).toMatchObject({ proposed: true });
  });

  it("says plainly when nothing matches, or the date is in the past", async () => {
    const w = world();
    const { c } = ctx(w);
    expect(await run(c, { scope: "program", target: "Nonexistent", date: "2027-01-02", when: "after" })).toMatchObject({ error: expect.stringContaining("could not find") });
    expect(await run(c, { scope: "account", target: "Globex", date: "2026-12-01", when: "from" })).toMatchObject({ error: expect.stringContaining("in the past") });
    expect(w.agent_actions).toHaveLength(0);
  });

  it("does not let a member propose changes to a whole program or someone else's account", async () => {
    const w = world();
    expect(await run(ctx(w, user("member", "u2")).c, { scope: "account", target: "Globex", date: "2027-01-02", when: "after" })).toMatchObject({ error: expect.stringContaining("your own accounts") });
    expect(await run(ctx(w).c, { scope: "program", target: "CPG Pricing", date: "2027-01-02", when: "after" })).toMatchObject({ error: expect.stringContaining("Only managers") });
    expect(w.agent_actions).toHaveLength(0);
  });
});

describe("approving the card", () => {
  it("applies the re-plan when a person approves, and says it is undoable", async () => {
    const w = world();
    const { c } = ctx(w);
    await run(c, { scope: "account", target: "Globex", date: "2027-01-02", when: "after" });
    const id = w.agent_actions[0].id as string;
    expect(await decideAction(fakeDb(w), user("member"), id, true)).toMatchObject({ status: "executed" });
    expect(dueOf(w, "s1")).toBe("2027-01-04");
    expect(dueOf(w, "s2")).toBe("2027-01-06");
    expect(w.agent_actions[0].status).toBe("executed");
    expect(String(w.agent_messages[0].content)).toContain("undo it for 24 hours");
  });

  it("rejecting changes nothing", async () => {
    const w = world();
    await run(ctx(w).c, { scope: "account", target: "Globex", date: "2027-01-02", when: "after" });
    await decideAction(fakeDb(w), user("member"), w.agent_actions[0].id as string, false);
    expect(dueOf(w, "s1")).toBe("2026-12-29");
    expect(w.agent_actions[0].status).toBe("rejected");
  });

  it("makes a whole-program change ask twice, and keeps the card open until confirmed", async () => {
    const w = world();
    const { c, cards } = ctx(w, user("manager", "m1"));
    await run(c, { scope: "program", target: "CPG Pricing", date: "2027-01-02", when: "after" });
    expect(cards[0]).toMatchObject({ needsConfirm: true });
    const id = w.agent_actions[0].id as string;
    await expect(decideAction(fakeDb(w), user("manager", "m1"), id, true)).rejects.toMatchObject({ status: 409, data: { code: "needs_confirm" } });
    expect(w.agent_actions[0].status).toBe("proposed");
    expect(dueOf(w, "s1")).toBe("2026-12-29");
    expect(await decideAction(fakeDb(w), user("manager", "m1"), id, true, { confirmLarge: true })).toMatchObject({ status: "executed" });
    expect(dueOf(w, "s1")).toBe("2027-01-04");
  });

  it("stops if the picture changed a lot since the preview, and changes nothing", async () => {
    const w = world();
    // 30 more people join before approval.
    await run(ctx(w).c, { scope: "account", target: "Globex", date: "2027-01-02", when: "after" });
    for (let k = 0; k < 30; k++) { w.steps.push({ ...w.steps[0], id: `x${k}`, track_id: `tx${k}`, contact_id: `px${k}` }); w.contacts.push({ id: `px${k}`, full_name: `P ${k}`, account_id: "a3", country: "US", do_not_contact: false, exclude: false, deleted_at: null }); w.contact_tracks.push({ id: `tx${k}`, status: "active" }); }
    await expect(decideAction(fakeDb(w), user("member"), w.agent_actions[0].id as string, true)).rejects.toMatchObject({ status: 409, data: { code: "plan_changed" } });
    expect(w.agent_actions[0].status).toBe("failed");
    expect(dueOf(w, "s1")).toBe("2026-12-29");
  });
});

describe("list_programs", () => {
  it("reports status in plain words", async () => {
    const w = world();
    w.programs[1].status = "paused";
    const tool = REPLAN_TOOLS.find((t) => t.name === "list_programs")!;
    const r = (await (tool.run as (c: unknown, i: unknown) => Promise<{ programs: Array<{ name: string; status: string }> }>)({ db: fakeDb({ ...w, accounts: w.accounts }) }, {}));
    expect(r.programs.map((p) => `${p.name}:${p.status}`).sort()).toEqual(["CPG Legal:paused", "CPG Pricing:active"]);
  });
});
