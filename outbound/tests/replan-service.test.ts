import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionUser } from "@/lib/auth/session";
import { DEFAULT_CAPS } from "@/lib/caps/schedule";
import { fakeDb, type Row } from "./helpers/fake-db";

/**
 * The replan and pause services, over an in-memory database. The engine itself is tested in redate.test.ts;
 * here the question is: does the service load the right people, save an undo, refuse the right requests,
 * and leave everything else alone?
 */

vi.mock("@/lib/activity/log", () => ({ logActivity: vi.fn(async () => undefined) }));
vi.mock("@/lib/campaigns/context", () => ({
  loadPlanningContext: vi.fn(async () => ({
    today: "2026-12-28",
    caps: DEFAULT_CAPS,
    ctx: { prospectHolidays: () => new Set(["2027-01-01"]), teamHolidays: new Set(["2027-01-01"]), outOfOffice: new Map(), quietPeriods: [] },
  })),
  loadScheduledTouches: vi.fn(async () => []),
}));

import { applyReplan, previewReplan, resumeProgram, undoReplanRun } from "@/lib/replan/service";
import { assertNotPaused, pauseProgram } from "@/lib/programs/service";

const user = (role: SessionUser["role"], id = "u1"): SessionUser => ({ authUserId: "a", id, email: "x@x.com", name: "Sam Lee", role, avatarUrl: null });
const AFTER_2_JAN = { kind: "after" as const, date: "2027-01-02" };

function world(extra: Record<string, Row[]> = {}) {
  const steps: Row[] = [
    { id: "s1", campaign_id: "c1", track_id: "t1", contact_id: "p1", assignee_id: "u1", channel: "email", sequence_no: 1, due_date: "2026-12-29", scheduled_date: "2026-12-29", status: "due", send_state: null, subject: "Hello", body: "Hi", deleted_at: null, moved_from_date: null, moved_reason: null },
    { id: "s2", campaign_id: "c1", track_id: "t1", contact_id: "p1", assignee_id: "u1", channel: "email", sequence_no: 2, due_date: "2026-12-31", scheduled_date: "2026-12-31", status: "upcoming", send_state: "queued", subject: "Follow up", body: "Following up from last week", deleted_at: null, moved_from_date: null, moved_reason: null },
    { id: "s3", campaign_id: "c1", track_id: "t2", contact_id: "p2", assignee_id: "u1", channel: "email", sequence_no: 1, due_date: "2026-12-29", scheduled_date: "2026-12-29", status: "due", send_state: null, subject: "Hi", body: "x", deleted_at: null, moved_from_date: null, moved_reason: null },
  ];
  return {
    accounts: [{ id: "a1", name: "Acme", owner_id: "u1", program_id: "g1", deleted_at: null, archived: false }, { id: "a2", name: "Other", owner_id: "u2", program_id: "g1", deleted_at: null, archived: false }],
    campaigns: [{ id: "c1", account_id: "a1", owner_id: "u1", status: "active", deleted_at: null }],
    steps,
    contacts: [{ id: "p1", full_name: "Pat One", account_id: "a1", country: "US", do_not_contact: false, exclude: false }, { id: "p2", full_name: "Rae Two", account_id: "a1", country: "US", do_not_contact: false, exclude: false }],
    contact_tracks: [{ id: "t1", status: "active" }, { id: "t2", status: "active" }],
    responses: [] as Row[],
    programs: [{ id: "g1", name: "Pricing", status: "active", muted_until: null, deleted_at: null, is_default: false }],
    replan_runs: [] as Row[],
    ...extra,
  };
}
const byId = (rows: Row[], id: string) => rows.find((r) => r.id === id)!;

beforeEach(() => vi.clearAllMocks());

describe("previewing", () => {
  it("changes nothing", async () => {
    const w = world();
    const p = await previewReplan(fakeDb(w), user("member"), { scope: "account", id: "a1" }, AFTER_2_JAN);
    expect(p.plan.ok).toBe(true);
    expect(p.text).toContain("Replan Acme");
    expect(byId(w.steps, "s1").due_date).toBe("2026-12-29");
    expect(w.replan_runs).toHaveLength(0);
  });
});

describe("applying a replan", () => {
  it("moves the open steps, keeps the spacing, saves an undo and marks why", async () => {
    const w = world();
    const r = await applyReplan(fakeDb(w), user("member"), { scope: "account", id: "a1" }, AFTER_2_JAN, { requestText: "replan Acme after 2 Jan" });
    expect(byId(w.steps, "s1")).toMatchObject({ due_date: "2027-01-04", scheduled_date: "2027-01-04", status: "upcoming", moved_from_date: "2026-12-29" });
    expect(String(byId(w.steps, "s1").moved_reason)).toContain("Replanned from 2027-01-04 by Sam");
    expect(byId(w.steps, "s2").due_date).toBe("2027-01-06"); // 2 working days after the first, as before
    expect(w.replan_runs).toHaveLength(1);
    expect(w.replan_runs[0]).toMatchObject({ scope: "account", scope_id: "a1", step_count: 3, request_text: "replan Acme after 2 Jan" });
    expect(Date.parse(r.undoUntil) - Date.now()).toBeGreaterThan(23 * 3600_000);
  });

  it("takes a queued email back out of the send queue", async () => {
    const w = world();
    await applyReplan(fakeDb(w), user("member"), { scope: "account", id: "a1" }, AFTER_2_JAN);
    expect(byId(w.steps, "s2").send_state).toBeNull();
  });

  it("leaves a person who replied alone", async () => {
    const w = world({ responses: [{ contact_id: "p2", state: "pending", classification: "positive" }] });
    await applyReplan(fakeDb(w), user("member"), { scope: "account", id: "a1" }, AFTER_2_JAN);
    expect(byId(w.steps, "s3").due_date).toBe("2026-12-29");
    expect(byId(w.steps, "s1").due_date).toBe("2027-01-04");
  });

  it("can re-plan one person only", async () => {
    const w = world();
    await applyReplan(fakeDb(w), user("member"), { scope: "person", id: "p2" }, AFTER_2_JAN);
    expect(byId(w.steps, "s3").due_date).toBe("2027-01-04");
    expect(byId(w.steps, "s1").due_date).toBe("2026-12-29");
  });

  it("refuses a date in the past and changes nothing", async () => {
    const w = world();
    await expect(applyReplan(fakeDb(w), user("member"), { scope: "account", id: "a1" }, { kind: "from", date: "2026-12-20" })).rejects.toMatchObject({ status: 422 });
    expect(byId(w.steps, "s1").due_date).toBe("2026-12-29");
    expect(w.replan_runs).toHaveLength(0);
  });
});

describe("who may re-plan what", () => {
  it("lets a member re-plan their own account, not someone else's", async () => {
    const w = world();
    await expect(previewReplan(fakeDb(w), user("member", "u2"), { scope: "account", id: "a1" }, AFTER_2_JAN)).rejects.toMatchObject({ status: 403 });
    await expect(previewReplan(fakeDb(w), user("member", "u2"), { scope: "person", id: "p1" }, AFTER_2_JAN)).rejects.toMatchObject({ status: 403 });
    await expect(previewReplan(fakeDb(w), user("manager", "m1"), { scope: "account", id: "a1" }, AFTER_2_JAN)).resolves.toBeDefined();
  });

  it("keeps whole-program changes to managers, and asks twice", async () => {
    const w = world();
    await expect(previewReplan(fakeDb(w), user("member"), { scope: "program", id: "g1" }, AFTER_2_JAN)).rejects.toMatchObject({ status: 403 });
    await expect(applyReplan(fakeDb(w), user("manager", "m1"), { scope: "program", id: "g1" }, AFTER_2_JAN)).rejects.toMatchObject({ status: 409, data: { code: "needs_confirm" } });
    expect(byId(w.steps, "s1").due_date).toBe("2026-12-29");
    const ok = await applyReplan(fakeDb(w), user("manager", "m1"), { scope: "program", id: "g1" }, AFTER_2_JAN, { confirmLarge: true });
    expect(ok.summary.steps).toBe(3);
    expect(byId(w.steps, "s1").due_date).toBe("2027-01-04");
  });
});

describe("undo", () => {
  it("puts the dates back, once", async () => {
    const w = world();
    const db = fakeDb(w);
    const run = await applyReplan(db, user("member"), { scope: "account", id: "a1" }, AFTER_2_JAN);
    const u = await undoReplanRun(db, user("member"), run.runId);
    expect(u.restored).toBe(3);
    expect(byId(w.steps, "s1")).toMatchObject({ due_date: "2026-12-29", status: "due", moved_from_date: null });
    await expect(undoReplanRun(db, user("member"), run.runId)).rejects.toThrow(/already undone/);
  });

  it("does not touch a step that was done or moved again since", async () => {
    const w = world();
    const db = fakeDb(w);
    const run = await applyReplan(db, user("member"), { scope: "account", id: "a1" }, AFTER_2_JAN);
    byId(w.steps, "s1").status = "done";
    byId(w.steps, "s3").due_date = "2027-01-20";
    const u = await undoReplanRun(db, user("member"), run.runId);
    expect(u).toMatchObject({ restored: 1, skipped: 2 });
    expect(byId(w.steps, "s1").due_date).toBe("2027-01-04");
    expect(byId(w.steps, "s3").due_date).toBe("2027-01-20");
  });

  it("closes after 24 hours, and only the owner or a manager may undo", async () => {
    const w = world();
    const db = fakeDb(w);
    const run = await applyReplan(db, user("member"), { scope: "account", id: "a1" }, AFTER_2_JAN);
    await expect(undoReplanRun(db, user("member", "u2"), run.runId)).rejects.toMatchObject({ status: 403 });
    w.replan_runs[0].expires_at = new Date(Date.now() - 1000).toISOString();
    await expect(undoReplanRun(db, user("manager", "m1"), run.runId)).rejects.toThrow(/undo window has passed/);
  });
});

describe("pause", () => {
  it("stops sending and launching for the whole program, and pulls queued emails back", async () => {
    const w = world();
    const db = fakeDb(w);
    await expect(assertNotPaused(db, "a1")).resolves.toBeUndefined();
    const r = await pauseProgram(db, user("manager", "m1"), "g1", "Hold until the new pricing page is live");
    expect(r.pulledFromQueue).toBe(1);
    expect(byId(w.steps, "s2").send_state).toBeNull();
    expect(w.programs[0]).toMatchObject({ status: "paused", pause_reason: "Hold until the new pricing page is live" });
    await expect(assertNotPaused(db, "a1")).rejects.toMatchObject({ status: 409, data: { code: "program_paused" } });
  });

  it("is for managers only", async () => {
    await expect(pauseProgram(fakeDb(world()), user("member"), "g1", null)).rejects.toMatchObject({ status: 403 });
  });

  it("resumes by re-planning from the date given, then switches the program on", async () => {
    const w = world();
    const db = fakeDb(w);
    await pauseProgram(db, user("manager", "m1"), "g1", null);
    await expect(resumeProgram(db, user("manager", "m1"), "g1", { startDate: "2027-01-05" })).rejects.toMatchObject({ status: 409, data: { code: "needs_confirm" } });
    expect(w.programs[0].status).toBe("paused"); // nothing changed until confirmed
    const r = await resumeProgram(db, user("manager", "m1"), "g1", { startDate: "2027-01-05", confirmLarge: true });
    expect(r.replanned?.summary.steps).toBe(3);
    expect(byId(w.steps, "s1").due_date).toBe("2027-01-05");
    expect(w.programs[0]).toMatchObject({ status: "active", paused_at: null });
  });

  it("can resume and keep the original dates", async () => {
    const w = world();
    const db = fakeDb(w);
    await pauseProgram(db, user("manager", "m1"), "g1", null);
    await resumeProgram(db, user("manager", "m1"), "g1", { keepDates: true });
    expect(w.programs[0].status).toBe("active");
    expect(byId(w.steps, "s1").due_date).toBe("2026-12-29");
  });
});
