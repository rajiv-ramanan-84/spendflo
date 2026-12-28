import { beforeEach, describe, expect, it, vi } from "vitest";
import { ActionError } from "@/lib/campaigns/actions";
import type { SessionUser } from "@/lib/auth/session";

/**
 * Sending real email is the part that must not go wrong: never twice, never past a refusal,
 * and a failure is recorded where a person can see it. Gmail and the draft step are replaced;
 * the claim, release, queue and worker logic in app-send.ts is the real code.
 */

const gmail = vi.hoisted(() => ({ sendDraft: vi.fn(), getMessage: vi.fn(), token: vi.fn() }));
const exec = vi.hoisted(() => ({ createGmailDraftForStep: vi.fn(), markDone: vi.fn() }));
vi.mock("@/lib/google/gmail", () => ({
  sendDraft: gmail.sendDraft,
  getMessage: gmail.getMessage,
  senderFor: vi.fn(async () => ({ token: gmail.token })),
  GoogleAuthError: class GoogleAuthError extends Error {},
}));
vi.mock("@/lib/steps/execute", () => exec);
vi.mock("@/lib/activity/log", () => ({ logActivity: vi.fn(async () => undefined) }));

import { cancelQueued, enqueueBulk, processDueSends, sendStepFromApp } from "@/lib/sending/app-send";

type Row = Record<string, unknown>;

/** Just enough of the Supabase query builder for the calls app-send.ts makes, over plain arrays. */
function fakeDb(t: Record<string, Row[]>) {
  class Q implements PromiseLike<{ data: Row[] | Row | null; error: null }> {
    private op: "select" | "update" = "select";
    private patch: Row = {};
    private rows: Array<(r: Row) => boolean> = [];
    private returning = false;
    private max = Infinity;
    private sort: string | null = null;
    private single = false;
    constructor(private name: string) {}
    select() { if (this.op === "update") this.returning = true; return this; }
    update(p: Row) { this.op = "update"; this.patch = p; return this; }
    eq(c: string, v: unknown) { this.rows.push((r) => r[c] === v); return this; }
    neq(c: string, v: unknown) { this.rows.push((r) => r[c] !== v); return this; }
    in(c: string, a: unknown[]) { this.rows.push((r) => a.includes(r[c])); return this; }
    is(c: string, v: null) { this.rows.push((r) => (r[c] ?? null) === v); return this; }
    lt(c: string, v: string) { this.rows.push((r) => String(r[c]) < v); return this; }
    lte(c: string, v: string) { this.rows.push((r) => r[c] != null && String(r[c]) <= v); return this; }
    or(expr: string) {
      const parts = expr.split(",").map((p) => p.split("."));
      this.rows.push((r) => parts.some(([c, op, v]) => (op === "is" ? (r[c] ?? null) === null : String(r[c]) === v)));
      return this;
    }
    order(c: string) { this.sort = c; return this; }
    limit(n: number) { this.max = n; return this; }
    maybeSingle() { this.single = true; return this; }
    private run() {
      let hit = (t[this.name] ?? []).filter((r) => this.rows.every((f) => f(r)));
      if (this.sort) hit = [...hit].sort((a, b) => String(a[this.sort!]).localeCompare(String(b[this.sort!])));
      hit = hit.slice(0, this.max);
      if (this.op === "update") for (const r of hit) Object.assign(r, this.patch);
      const out = this.op === "update" && !this.returning ? null : hit.map((r) => ({ ...r }));
      return { data: this.single ? (out?.[0] ?? null) : out, error: null as null };
    }
    then<A, B>(f?: ((v: { data: Row[] | Row | null; error: null }) => A | PromiseLike<A>) | null, r?: ((e: unknown) => B | PromiseLike<B>) | null) {
      return Promise.resolve(this.run()).then(f, r);
    }
  }
  return { from: (n: string) => new Q(n) } as never;
}

const user = (role: SessionUser["role"], id = "u1"): SessionUser => ({ authUserId: "a", id, email: "x@x.com", name: "X", role, avatarUrl: null });
const settings = (o: Row = {}) => ({ id: true, per_address_max: 30, warn_at: 25, protect_core: "block", app_send: true, bulk_max: 50, pace_seconds: 90, ...o });
const step = (o: Row = {}) => ({ id: "s1", status: "due", deleted_at: null, send_state: null, send_error: null, ...o });

beforeEach(() => {
  vi.clearAllMocks();
  exec.createGmailDraftForStep.mockResolvedValue({ draftId: "d1", from: "me@out.com", assigneeId: "u1", mailboxId: null });
  exec.markDone.mockResolvedValue({ started: 0 });
  gmail.token.mockResolvedValue("tok");
  gmail.sendDraft.mockResolvedValue({ id: "m1", threadId: "th1" });
  gmail.getMessage.mockResolvedValue({ internalDate: "1780000000000", payload: null });
});

describe("sending one email from the app", () => {
  it("sends the draft once, records it, and leaves the step clear of the queue", async () => {
    const steps = [step()];
    const db = fakeDb({ sending_settings: [settings()], steps });
    const r = await sendStepFromApp(db, user("member"), "s1");
    expect(r).toMatchObject({ sent: true, from: "me@out.com" });
    expect(gmail.sendDraft).toHaveBeenCalledTimes(1);
    expect(gmail.sendDraft).toHaveBeenCalledWith("tok", "d1");
    expect(exec.markDone).toHaveBeenCalledWith(expect.anything(), expect.anything(), "s1", expect.objectContaining({ sentFrom: "me@out.com", note: "Sent from the app" }));
    expect(steps[0]).toMatchObject({ send_state: null, gmail_draft_id: null, gmail_thread_id: "th1", gmail_message_id: "m1" });
  });

  it("never sends twice: a second click while one is in flight is refused", async () => {
    const db = fakeDb({ sending_settings: [settings()], steps: [step({ send_state: "sending" })] });
    await expect(sendStepFromApp(db, user("member"), "s1")).rejects.toMatchObject({ status: 409 });
    expect(exec.createGmailDraftForStep).not.toHaveBeenCalled();
    expect(gmail.sendDraft).not.toHaveBeenCalled();
  });

  it("refuses a step that is already queued, and one that is closed", async () => {
    const queued = fakeDb({ sending_settings: [settings()], steps: [step({ send_state: "queued" })] });
    await expect(sendStepFromApp(queued, user("member"), "s1")).rejects.toMatchObject({ status: 409 });
    const done = fakeDb({ sending_settings: [settings()], steps: [step({ status: "done" })] });
    await expect(sendStepFromApp(done, user("member"), "s1")).rejects.toMatchObject({ status: 409 });
    expect(gmail.sendDraft).not.toHaveBeenCalled();
  });

  it("can be switched off by an admin", async () => {
    const steps = [step()];
    const db = fakeDb({ sending_settings: [settings({ app_send: false })], steps });
    await expect(sendStepFromApp(db, user("member"), "s1")).rejects.toMatchObject({ status: 403 });
    expect(steps[0].send_state).toBeNull();
    expect(exec.createGmailDraftForStep).not.toHaveBeenCalled();
  });

  it("does not send when a rule refuses, and frees the step to try again", async () => {
    exec.createGmailDraftForStep.mockRejectedValue(new ActionError("a@o.com has sent 30 of 30 today. That is the daily limit.", 409, { code: "cap" }));
    const steps = [step()];
    const db = fakeDb({ sending_settings: [settings()], steps });
    await expect(sendStepFromApp(db, user("member"), "s1")).rejects.toMatchObject({ status: 409, data: { code: "cap" } });
    expect(gmail.sendDraft).not.toHaveBeenCalled();
    expect(steps[0].send_state).toBeNull();
  });

  it("reports a Gmail failure, sends nothing, and frees the step", async () => {
    gmail.sendDraft.mockRejectedValue(new Error("Gmail 403: rate limit"));
    const steps = [step()];
    const db = fakeDb({ sending_settings: [settings()], steps });
    await expect(sendStepFromApp(db, user("member"), "s1")).rejects.toMatchObject({ status: 502 });
    expect(exec.markDone).not.toHaveBeenCalled();
    expect(steps[0].send_state).toBeNull();
  });

  it("still reports success when the email is out but marking it done fails, and says it will catch up", async () => {
    exec.markDone.mockRejectedValue(new Error("db down"));
    const steps = [step()];
    const db = fakeDb({ sending_settings: [settings()], steps });
    const r = await sendStepFromApp(db, user("member"), "s1");
    expect(r.sent).toBe(true);
    expect(r).toHaveProperty("warning");
    // The thread is saved first, so Gmail detection can finish the job.
    expect(steps[0]).toMatchObject({ gmail_thread_id: "th1", send_state: null });
  });

  it("treats 'already closed' from Gmail detection winning the race as a normal success", async () => {
    exec.markDone.mockRejectedValue(new ActionError("This step is already closed"));
    const db = fakeDb({ sending_settings: [settings()], steps: [step()] });
    const r = await sendStepFromApp(db, user("member"), "s1");
    expect(r).not.toHaveProperty("warning");
  });
});

describe("the queue worker", () => {
  const past = "2026-11-19T05:00:00.000Z";
  const now = new Date("2026-11-19T06:00:00.000Z");
  const queued = (id: string, o: Row = {}) => step({ id, send_state: "queued", send_after: past, send_queued_by: "boss", ...o });
  const users = [{ id: "boss", email: "b@x.com", name: "Boss", role: "manager", active: true, avatar_url: null }];

  it("sends what is due, leaves what is not, and sends each email once", async () => {
    const steps = [queued("a"), queued("b"), queued("later", { send_after: "2026-11-19T07:00:00.000Z" })];
    const db = fakeDb({ sending_settings: [settings()], steps, users });
    exec.createGmailDraftForStep.mockImplementation(async (_d: unknown, _u: unknown, id: string) => ({ draftId: `d-${id}`, from: "me@out.com", assigneeId: "u1", mailboxId: null }));
    const r = await processDueSends(db, now);
    expect(r).toMatchObject({ due: 2, sent: 2, failed: 0 });
    expect(gmail.sendDraft.mock.calls.map((c) => c[1]).sort()).toEqual(["d-a", "d-b"]);
    expect(steps.find((s) => s.id === "later")!.send_state).toBe("queued");
    // A second pass finds nothing left to send.
    expect(await processDueSends(db, now)).toMatchObject({ due: 0, sent: 0 });
    expect(gmail.sendDraft).toHaveBeenCalledTimes(2);
  });

  it("acts as the person who queued it", async () => {
    const db = fakeDb({ sending_settings: [settings()], steps: [queued("a")], users });
    await processDueSends(db, now);
    expect(exec.createGmailDraftForStep).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ id: "boss", role: "manager" }), "a", expect.anything());
  });

  it("records a refusal on the row, keeps going, and does not retry it blindly", async () => {
    exec.createGmailDraftForStep.mockImplementation(async (_d: unknown, _u: unknown, id: string) => {
      if (id === "a") throw new ActionError("me@out.com has sent 30 of 30 today. That is the daily limit.", 409);
      return { draftId: `d-${id}`, from: "me@out.com", assigneeId: "u1", mailboxId: null };
    });
    const steps = [queued("a"), queued("b")];
    const db = fakeDb({ sending_settings: [settings()], steps, users });
    const r = await processDueSends(db, now);
    expect(r).toMatchObject({ sent: 1, failed: 1 });
    expect(steps[0]).toMatchObject({ send_state: "failed", send_after: null });
    expect(String(steps[0].send_error)).toMatch(/daily limit/);
    expect((await processDueSends(db, now)).due).toBe(0);
  });

  it("does not send for someone who has left the team", async () => {
    const steps = [queued("a")];
    const db = fakeDb({ sending_settings: [settings()], steps, users: [{ ...users[0], active: false }] });
    const r = await processDueSends(db, now);
    expect(r).toMatchObject({ sent: 0, failed: 1 });
    expect(gmail.sendDraft).not.toHaveBeenCalled();
    expect(String(steps[0].send_error)).toMatch(/no longer active/);
  });

  it("flags a send that died half way for a person to check, instead of retrying it", async () => {
    const steps = [step({ id: "stuck", send_state: "sending", updated_at: "2026-11-19T05:30:00.000Z" }), step({ id: "fresh", send_state: "sending", updated_at: "2026-11-19T05:58:00.000Z" })];
    const db = fakeDb({ sending_settings: [settings()], steps, users });
    await processDueSends(db, now);
    expect(steps[0].send_state).toBe("failed");
    expect(String(steps[0].send_error)).toMatch(/Sent folder/);
    expect(steps[1].send_state).toBe("sending");
    expect(gmail.sendDraft).not.toHaveBeenCalled();
  });
});

describe("bulk limits", () => {
  it("refuses an empty batch, one over the cap, and one while sending is off", async () => {
    const db = fakeDb({ sending_settings: [settings({ bulk_max: 3 })], steps: [] });
    await expect(enqueueBulk(db, user("manager"), [])).rejects.toThrow(/at least one/i);
    await expect(enqueueBulk(db, user("manager"), ["a", "b", "c", "d"])).rejects.toThrow(/up to 3/);
    const off = fakeDb({ sending_settings: [settings({ app_send: false })], steps: [] });
    await expect(enqueueBulk(off, user("manager"), ["a"])).rejects.toMatchObject({ status: 403 });
  });
});

describe("stopping", () => {
  const rows = () => [step({ id: "mine", send_state: "queued", send_queued_by: "u1" }), step({ id: "theirs", send_state: "queued", send_queued_by: "u2" }), step({ id: "going", send_state: "sending", send_queued_by: "u1" })];

  it("takes back a person's own queued emails and never touches one already sending", async () => {
    const steps = rows();
    const db = fakeDb({ steps });
    expect(await cancelQueued(db, user("member"))).toEqual({ cancelled: 1 });
    expect(steps.map((s) => s.send_state)).toEqual([null, "queued", "sending"]);
  });

  it("lets a manager take back someone else's by name, but not everyone's by accident", async () => {
    const steps = rows();
    const db = fakeDb({ steps });
    expect(await cancelQueued(db, user("manager"), ["theirs"])).toEqual({ cancelled: 1 });
    expect(steps[1].send_state).toBeNull();
    expect(steps[0].send_state).toBe("queued");
    // With no list, even a manager only stops their own.
    expect(await cancelQueued(fakeDb({ steps: rows() }), user("manager"))).toEqual({ cancelled: 1 });
  });

  it("does not let a member name someone else's email", async () => {
    const steps = rows();
    const db = fakeDb({ steps });
    expect(await cancelQueued(db, user("member"), ["theirs"])).toEqual({ cancelled: 0 });
    expect(steps[1].send_state).toBe("queued");
  });
});
