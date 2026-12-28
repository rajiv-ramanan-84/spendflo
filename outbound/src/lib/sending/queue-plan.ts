import type { SendState } from "./rules";

/**
 * The send queue's rules, kept pure so the screen, the server and the tests agree.
 * Nothing here talks to the database or to Gmail.
 */

/** How long a click on Send can still be taken back. The email is not sent until this has passed. */
export const UNDO_SECONDS = 15;

export type QueueStatus = "ready" | "warn" | "later" | "blocked";

/**
 * What a row in the queue shows, from the same verdict a single send gets.
 * ready: goes out. warn: goes out, but past the warning level. later: the inbox is full today, so it waits.
 * blocked: a rule says no right now (paused inbox, company-domain rule).
 */
export function queueStatus(v: { block: { code: "paused" | "cap" | "core"; message: string } | null; state: SendState }): { status: QueueStatus; reason: string | null } {
  if (v.block) return v.block.code === "cap" ? { status: "later", reason: v.block.message } : { status: "blocked", reason: v.block.message };
  if (v.state === "warn") return { status: "warn", reason: null };
  return { status: "ready", reason: null };
}

/** Rows ticked when the screen opens: only the clean ones. A warning is a decision, so a person makes it. */
export const tickedByDefault = (s: QueueStatus) => s === "ready";

/** Only these can be sent. A row over the limit or blocked stays out of a batch. */
export const sendable = (s: QueueStatus) => s === "ready" || s === "warn";

/**
 * When each email in a batch goes out. Emails from one inbox are spaced `paceSeconds` apart, with a little
 * jitter so it does not look like a machine. The first goes straight away unless that inbox already has
 * mail waiting, in which case the new ones line up behind it.
 */
export function pacedTimes(o: { now: Date; paceSeconds: number; count: number; lastQueuedAt?: Date | null; rand?: () => number }): Date[] {
  const rand = o.rand ?? Math.random;
  const gap = () => Math.round(o.paceSeconds * (0.75 + rand() * 0.5)) * 1000;
  const out: Date[] = [];
  let t = o.lastQueuedAt && o.lastQueuedAt.getTime() >= o.now.getTime() ? new Date(o.lastQueuedAt.getTime() + gap()) : new Date(o.now);
  for (let i = 0; i < o.count; i++) {
    out.push(t);
    t = new Date(t.getTime() + gap());
  }
  return out;
}

/** The numbers on top of the queue and in the confirmation. */
export function summarize<T extends { status: QueueStatus | "queued" | "sending"; from: string }>(rows: T[], ticked: Set<string>, idOf: (r: T) => string) {
  const count = (s: string) => rows.filter((r) => r.status === s).length;
  const picked = rows.filter((r) => ticked.has(idOf(r)) && sendable(r.status as QueueStatus));
  const byInbox = new Map<string, number>();
  for (const r of picked) byInbox.set(r.from, (byInbox.get(r.from) ?? 0) + 1);
  return { ready: count("ready"), warn: count("warn"), later: count("later"), blocked: count("blocked"), queued: count("queued") + count("sending"), picked: picked.length, byInbox: [...byInbox.entries()].map(([from, n]) => ({ from, n })).sort((a, b) => b.n - a.n) };
}

/** "About 38 minutes" for a batch of this size at this pace: the longest inbox queue decides. */
export function etaMinutes(byInbox: Array<{ n: number }>, paceSeconds: number): number {
  const longest = Math.max(0, ...byInbox.map((b) => b.n));
  return Math.max(0, Math.ceil(((longest - 1) * paceSeconds) / 60));
}
