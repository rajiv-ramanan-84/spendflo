import { describe, expect, it } from "vitest";
import { etaMinutes, pacedTimes, queueStatus, sendable, summarize, tickedByDefault, UNDO_SECONDS } from "@/lib/sending/queue-plan";
import { verdictFrom, type StepFacts } from "@/lib/sending/guard";
import { DEFAULT_SENDING, dayState, effectiveWarn } from "@/lib/sending/rules";
import type { Inbox } from "@/lib/sending/usage";
import type { SessionUser } from "@/lib/auth/session";

const now = new Date("2026-11-19T06:00:00Z");

describe("undo window", () => {
  it("is 15 seconds", () => expect(UNDO_SECONDS).toBe(15));
});

describe("what each queue row shows", () => {
  it("ok is ready, warn is past the warning level", () => {
    expect(queueStatus({ block: null, state: "ok" }).status).toBe("ready");
    expect(queueStatus({ block: null, state: "warn" }).status).toBe("warn");
  });
  it("a full inbox waits for tomorrow; a pause or the company-domain rule blocks", () => {
    expect(queueStatus({ block: { code: "cap", message: "full" }, state: "full" })).toEqual({ status: "later", reason: "full" });
    expect(queueStatus({ block: { code: "paused", message: "p" }, state: "ok" }).status).toBe("blocked");
    expect(queueStatus({ block: { code: "core", message: "c" }, state: "ok" }).status).toBe("blocked");
  });
  it("only clean rows are ticked for you, but warnings can still be sent", () => {
    expect(tickedByDefault("ready")).toBe(true);
    expect(tickedByDefault("warn")).toBe(false);
    expect(sendable("warn")).toBe(true);
    expect(sendable("later")).toBe(false);
    expect(sendable("blocked")).toBe(false);
  });
});

describe("pacing", () => {
  it("sends the first now and spaces the rest by the pace", () => {
    const t = pacedTimes({ now, paceSeconds: 90, count: 4, rand: () => 0.5 });
    expect(t[0].getTime()).toBe(now.getTime());
    expect(t.map((x, i) => (i ? (x.getTime() - t[i - 1].getTime()) / 1000 : 0))).toEqual([0, 90, 90, 90]);
  });
  it("varies the gap by up to a quarter either way, and never goes backwards", () => {
    for (const r of [0, 0.999]) {
      const t = pacedTimes({ now, paceSeconds: 120, count: 5, rand: () => r });
      for (let i = 1; i < t.length; i++) {
        const gap = (t[i].getTime() - t[i - 1].getTime()) / 1000;
        expect(gap).toBeGreaterThanOrEqual(90);
        expect(gap).toBeLessThanOrEqual(150);
      }
    }
  });
  it("lines new mail up behind what an inbox already has waiting", () => {
    const last = new Date(now.getTime() + 10 * 60_000);
    const t = pacedTimes({ now, paceSeconds: 60, count: 2, lastQueuedAt: last, rand: () => 0.5 });
    expect(t[0].getTime()).toBe(last.getTime() + 60_000);
  });
  it("ignores a last-queued time that is already in the past", () => {
    const t = pacedTimes({ now, paceSeconds: 60, count: 1, lastQueuedAt: new Date(now.getTime() - 5 * 60_000), rand: () => 0.5 });
    expect(t[0].getTime()).toBe(now.getTime());
  });
  it("estimates the time from the busiest inbox", () => {
    expect(etaMinutes([{ n: 12 }, { n: 3 }], 90)).toBe(17); // 11 gaps of 90s
    expect(etaMinutes([{ n: 1 }], 90)).toBe(0);
    expect(etaMinutes([], 90)).toBe(0);
  });
});

describe("the summary", () => {
  const rows = [
    { id: "a", status: "ready" as const, from: "x@o.com" },
    { id: "b", status: "ready" as const, from: "x@o.com" },
    { id: "c", status: "warn" as const, from: "y@o.com" },
    { id: "d", status: "later" as const, from: "x@o.com" },
    { id: "e", status: "blocked" as const, from: "z@o.com" },
    { id: "f", status: "queued" as const, from: "x@o.com" },
  ];
  it("counts by status and only counts ticked rows that can go", () => {
    const s = summarize(rows, new Set(["a", "c", "d", "e"]), (r) => r.id);
    expect(s).toMatchObject({ ready: 2, warn: 1, later: 1, blocked: 1, queued: 1, picked: 2 });
    expect(s.byInbox).toEqual(expect.arrayContaining([{ from: "x@o.com", n: 1 }, { from: "y@o.com", n: 1 }]));
  });
});

// ---- The same rules as a single send, applied to a queue ----

const user = (role: SessionUser["role"]): SessionUser => ({ authUserId: "a", id: "u1", email: "m@x.com", name: "M", role, avatarUrl: null });
const step: StepFacts = { id: "s1", contactId: "c1", assigneeId: "u1", sendFromMailboxId: null, gmailThreadId: null };

function inbox(o: Partial<Inbox> & { email: string }): Inbox {
  const max = o.max ?? 30;
  const warn = o.warn ?? effectiveWarn(DEFAULT_SENDING, max);
  const sent = o.sent ?? 0;
  return {
    key: o.mailboxId ?? "own", mailboxId: null, writesAs: null, core: false, dedicated: false, connected: true, paused: false, pausedReason: null,
    warming: false, warmingDaysLeft: null, queued: 0, isDefault: true, ...o, max, warn, sent, left: Math.max(0, max - sent), state: dayState(sent, warn, max),
  };
}
const base = { user: user("member"), step, cfg: DEFAULT_SENDING, firstTouch: false, outreachExists: false };

describe("verdict for a row", () => {
  it("is fine well under the warning level", () => {
    const v = verdictFrom({ ...base, inboxes: [inbox({ email: "a@o.com", sent: 3 })] });
    expect(v.block).toBeNull();
    expect(queueStatus(v).status).toBe("ready");
  });
  it("warns on the 26th email of the day", () => {
    const v = verdictFrom({ ...base, inboxes: [inbox({ email: "a@o.com", sent: 25 })] });
    expect(queueStatus(v).status).toBe("warn");
  });
  it("holds the 31st for tomorrow", () => {
    const v = verdictFrom({ ...base, inboxes: [inbox({ email: "a@o.com", sent: 30 })] });
    expect(queueStatus(v).status).toBe("later");
  });
  it("blocks a paused inbox, and only managers and admins may override a limit", () => {
    const paused = verdictFrom({ ...base, inboxes: [inbox({ email: "a@o.com", paused: true, pausedReason: "bounces" })] });
    expect(queueStatus(paused).status).toBe("blocked");
    expect(verdictFrom({ ...base, user: user("manager"), inboxes: [inbox({ email: "a@o.com" })] }).canOverride).toBe(true);
    expect(verdictFrom({ ...base, inboxes: [inbox({ email: "a@o.com" })] }).canOverride).toBe(false);
  });
  it("blocks a cold first email from a company domain only when an outreach inbox exists", () => {
    const core = inbox({ email: "me@spendflo.com", core: true });
    expect(queueStatus(verdictFrom({ ...base, firstTouch: true, outreachExists: true, inboxes: [core] })).status).toBe("blocked");
    expect(queueStatus(verdictFrom({ ...base, firstTouch: true, outreachExists: false, inboxes: [core] })).status).toBe("ready");
    expect(queueStatus(verdictFrom({ ...base, firstTouch: false, outreachExists: true, inboxes: [core] })).status).toBe("ready");
    expect(queueStatus(verdictFrom({ ...base, firstTouch: true, outreachExists: true, cfg: { ...DEFAULT_SENDING, protectCore: "off" }, inboxes: [core] })).status).toBe("ready");
  });
  it("refuses an inbox the person is not set up to use", () => {
    expect(() => verdictFrom({ ...base, mailboxId: "other", inboxes: [inbox({ email: "a@o.com" })] })).toThrow();
  });
  it("counting down as rows are placed fills an inbox, then holds the rest", () => {
    // The queue adds one to `sent` per row placed; the 30th is the last that fits.
    const statuses = Array.from({ length: 33 }, (_, i) => queueStatus(verdictFrom({ ...base, inboxes: [inbox({ email: "a@o.com", sent: i })] })).status);
    expect(statuses.slice(0, 25).every((s) => s === "ready")).toBe(true);
    expect(statuses.slice(25, 30).every((s) => s === "warn")).toBe(true);
    expect(statuses.slice(30).every((s) => s === "later")).toBe(true);
  });
});
