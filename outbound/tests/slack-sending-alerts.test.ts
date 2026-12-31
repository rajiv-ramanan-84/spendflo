import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDb, type Row } from "./helpers/fake-db";

const slack = vi.hoisted(() => ({ postMessage: vi.fn(), configured: true }));
vi.mock("@/lib/slack/client", () => ({ postMessage: slack.postMessage, slackConfigured: () => slack.configured }));
vi.mock("@/lib/activity/log", () => ({ logActivity: vi.fn(async () => undefined) }));
vi.mock("@/lib/data/today", () => ({ loadToday: vi.fn() }));
vi.mock("@/lib/calendar/context", () => ({ loadCalendarContext: vi.fn() }));
const usage = vi.hoisted(() => ({ inboxesForUser: vi.fn() }));
vi.mock("@/lib/sending/usage", async (orig) => ({ ...(await orig<object>()), inboxesForUser: usage.inboxesForUser }));
vi.mock("@/lib/sending/health", async (orig) => ({ ...(await orig<object>()) }));

import { postBulkFinished, postInboxCapped, postInboxPaused } from "@/lib/slack/posts";
import { tellIfBatchDone, tellIfFull } from "@/lib/sending/app-send";
import { evaluateMailboxHealth } from "@/lib/sending/health";
import { bulkFinishedMessage, inboxCappedMessage, inboxPausedMessage } from "@/lib/slack/messages";

const world = (enabled: Record<string, boolean> = { morning: true, reply_alert: true }) => ({
  app_settings: [{ id: true, slack_channel_id: "C0TEAM0001", slack_post_times: {}, slack_posts_enabled: enabled }],
  mailboxes: [{ id: "m1", email: "sid@outreach.co", writes_as_user_id: "u1", connected_by: "u2", paused_at: null }],
  mailbox_operators: [{ mailbox_id: "m1", user_id: "u3" }],
  users: [
    { id: "u1", name: "Sid Shah", slack_user_id: "USID00001", active: true, email: "sid@spendflo.com" },
    { id: "u2", name: "Mouli K", slack_user_id: null, active: true, email: "mouli@spendflo.com" },
    { id: "u3", name: "Shweta R", slack_user_id: "USHW00003", active: true, email: "shweta@spendflo.com" },
  ],
  slack_posts: [] as Row[],
  steps: [] as Row[],
  contacts: [] as Row[],
});
const calls = () => slack.postMessage.mock.calls.map((c) => ({ to: c[0] as string, text: (c[1] as { text: string }).text, body: JSON.stringify(c[1]) }));

beforeEach(() => { vi.clearAllMocks(); slack.configured = true; slack.postMessage.mockResolvedValue({ ok: true, ts: "1.1", channel: "C" }); });

describe("the messages", () => {
  it("name the inbox, say what to do, and mention the people who can act", () => {
    const m = inboxPausedMessage({ email: "sid@outreach.co", reason: "Bounce rate 6% (3 of 50) in 14 days", operators: [{ name: "Sid Shah", slackUserId: "USID00001" }, { name: "Mouli K", slackUserId: null }] }, "https://app");
    expect(JSON.stringify(m)).toContain("<@USID00001>");
    expect(JSON.stringify(m)).toContain("Mouli");
    expect(JSON.stringify(m)).toContain("resume it");
    expect(inboxCappedMessage({ email: "a@b.co", sent: 30, max: 30, operators: [] }, "https://app").text).toContain("daily limit");
  });
  it("lead with how a bulk send went, and say nothing is retried when something failed", () => {
    const ok = bulkFinishedMessage({ person: { name: "Sid", slackUserId: null }, sent: 12, failed: 0, cancelled: 0 }, "https://app");
    expect(ok.text).toBe("Your bulk send finished: 12 sent");
    const bad = bulkFinishedMessage({ person: { name: "Sid", slackUserId: null }, sent: 10, failed: 2, cancelled: 1 }, "https://app");
    expect(bad.text).toBe("Your bulk send finished: 10 sent, 2 failed, 1 taken back out");
    expect(JSON.stringify(bad)).toContain("Nothing is retried on its own");
  });
});

describe("inbox alerts", () => {
  it("tells the channel when an inbox is paused, naming the people who run it, once a day", async () => {
    const db = fakeDb(world());
    expect(await postInboxPaused(db, { mailboxId: "m1", email: "sid@outreach.co", reason: "Bounce rate 6%" })).toMatchObject({ posted: true });
    const [c] = calls();
    expect(c.to).toBe("C0TEAM0001");
    expect(c.body).toContain("<@USID00001>");
    expect(c.body).toContain("<@USHW00003>");
    expect(await postInboxPaused(db, { mailboxId: "m1", email: "sid@outreach.co", reason: "again" })).toMatchObject({ posted: false });
    expect(calls()).toHaveLength(1);
  });

  it("stays quiet when Sending alerts are switched off, or Slack is not connected", async () => {
    expect(await postInboxPaused(fakeDb(world({ sending: false })), { mailboxId: "m1", email: "sid@outreach.co", reason: null })).toMatchObject({ posted: false, held: true });
    slack.configured = false;
    expect(await postInboxCapped(fakeDb(world()), { mailboxId: "m1", email: "sid@outreach.co", sent: 30, max: 30 })).toMatchObject({ posted: false });
    expect(slack.postMessage).not.toHaveBeenCalled();
  });

  it("the bounce check posts when it pauses an inbox", async () => {
    const w = world();
    const steps = Array.from({ length: 30 }, (_, i) => ({ id: `s${i}`, contact_id: `c${i}`, sent_from: "sid@outreach.co", channel: "email", status: "done", completed_at: new Date().toISOString() }));
    const contacts = Array.from({ length: 30 }, (_, i) => ({ id: `c${i}`, bounced: i < 3 }));
    Object.assign(w, { steps, contacts });
    const r = await evaluateMailboxHealth(fakeDb(w), new Date());
    expect(r.paused).toHaveLength(1);
    expect(w.mailboxes[0].paused_at).toBeTruthy();
    expect(calls().map((c) => c.text)).toEqual(["Inbox paused: sid@outreach.co"]);
  });

  it("tells Slack when a send uses up the inbox's day, and not before", async () => {
    const db = fakeDb(world());
    usage.inboxesForUser.mockResolvedValue({ inboxes: [{ email: "sid@outreach.co", mailboxId: "m1", sent: 29, max: 30 }] });
    await tellIfFull(db, "u1", "sid@outreach.co");
    expect(slack.postMessage).not.toHaveBeenCalled();
    usage.inboxesForUser.mockResolvedValue({ inboxes: [{ email: "sid@outreach.co", mailboxId: "m1", sent: 30, max: 30 }] });
    await tellIfFull(db, "u1", "SID@outreach.co");
    await tellIfFull(db, "u1", "sid@outreach.co");
    expect(calls()).toHaveLength(1);
    expect(calls()[0].text).toContain("daily limit");
  });

  it("a failure to reach inbox usage never breaks a send", async () => {
    usage.inboxesForUser.mockRejectedValue(new Error("db down"));
    await expect(tellIfFull(fakeDb(world()), "u1", "x@y.co")).resolves.toBeUndefined();
  });
});

describe("bulk send finished", () => {
  const batch = (rows: Array<[string, string | null]>) => rows.map(([status, send_state], i) => ({ id: `b${i}`, status, send_state, send_queued_by: "u1", send_queued_at: "2027-01-04T05:00:00.000Z" }));

  it("says nothing while any email in the batch is still waiting or being sent", async () => {
    const w = world(); w.steps = batch([["done", null], ["upcoming", "queued"], ["upcoming", "sending"]]);
    expect(await tellIfBatchDone(fakeDb(w), "u1", "2027-01-04T05:00:00.000Z")).toEqual({ done: false });
    expect(slack.postMessage).not.toHaveBeenCalled();
  });

  it("tells the person who queued it, directly, with the counts, once", async () => {
    const w = world(); w.steps = batch([["done", null], ["done", null], ["upcoming", "failed"], ["upcoming", null]]);
    const db = fakeDb(w);
    expect(await tellIfBatchDone(db, "u1", "2027-01-04T05:00:00.000Z")).toEqual({ done: true, sent: 2, failed: 1, cancelled: 1 });
    expect(await tellIfBatchDone(db, "u1", "2027-01-04T05:00:00.000Z")).toMatchObject({ done: true });
    const c = calls();
    expect(c).toHaveLength(1);
    expect(c[0].to).toBe("USID00001");
    expect(c[0].text).toBe("Your bulk send finished: 2 sent, 1 failed, 1 taken back out");
  });

  it("goes to the channel when the person has no Slack ID, and respects the switch", async () => {
    const w = world(); w.users[0].slack_user_id = null;
    await postBulkFinished(fakeDb(w), { userId: "u1", batchKey: "k", sent: 3, failed: 0, cancelled: 0 });
    expect(calls()[0].to).toBe("C0TEAM0001");
    slack.postMessage.mockClear();
    expect(await postBulkFinished(fakeDb(world({ sending: false })), { userId: "u1", batchKey: "k2", sent: 3, failed: 0, cancelled: 0 })).toMatchObject({ held: true });
    expect(slack.postMessage).not.toHaveBeenCalled();
  });
});
