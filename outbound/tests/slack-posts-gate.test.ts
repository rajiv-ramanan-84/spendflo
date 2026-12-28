import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDb, type Row } from "./helpers/fake-db";

const slack = vi.hoisted(() => ({ postMessage: vi.fn(), logged: [] as Array<{ action: string; after: unknown }> }));
vi.mock("@/lib/slack/client", () => ({ postMessage: slack.postMessage, slackConfigured: () => true }));
vi.mock("@/lib/activity/log", () => ({ logActivity: vi.fn(async (_db: unknown, e: { action: string; after: unknown }) => { slack.logged.push(e); }) }));
vi.mock("@/lib/data/today", () => ({ loadToday: vi.fn() }));
vi.mock("@/lib/calendar/context", () => ({ loadCalendarContext: vi.fn() }));

import { postAccountNote, sendReplyAlert } from "@/lib/slack/posts";

const world = (program: Row = {}, users: Row[] = []) => ({
  app_settings: [{ id: true, slack_channel_id: "C0TEAM0001", slack_post_times: {}, slack_posts_enabled: { reply_alert: true, morning: true } }],
  responses: [{ id: "r1", account_id: "a1", contact_id: "p1", track_id: null, classification: "positive", summary: "Wants a call", channel: "email", source: "detected", state: "pending" }],
  accounts: [{ id: "a1", name: "Acme", owner_id: "u1", program_id: "g1" }],
  contacts: [{ id: "p1", full_name: "Pat One", persona: null }],
  contact_tracks: [],
  programs: [{ id: "g1", name: "Pricing", status: "active", muted_until: null, notify: {}, always_positive: true, slack_channel_id: null, owner_id: "u9", ...program }],
  users: [{ id: "u1", name: "Owner One", slack_user_id: "UOWNER001" }, { id: "u9", name: "Lead Nine", slack_user_id: "ULEAD0009" }, ...users],
  slack_posts: [] as Row[],
});

beforeEach(() => { vi.clearAllMocks(); slack.logged.length = 0; slack.postMessage.mockResolvedValue({ ok: true, ts: "1.1", channel: "C" }); });
const calls = () => slack.postMessage.mock.calls.map((c) => c[0] as string);

describe("reply alerts and programs", () => {
  it("goes to the team channel when the program is active", async () => {
    expect(await sendReplyAlert(fakeDb(world()), "r1")).toMatchObject({ posted: true });
    expect(calls()).toEqual(["C0TEAM0001"]);
  });

  it("goes to the program's own channel when it has one", async () => {
    await sendReplyAlert(fakeDb(world({ slack_channel_id: "C0PRICING1" })), "r1");
    expect(calls()).toEqual(["C0PRICING1"]);
  });

  it("holds an ordinary reply from a muted program, and records that it was held", async () => {
    const w = world({ status: "muted" });
    w.responses[0].classification = "neutral";
    expect(await sendReplyAlert(fakeDb(w), "r1")).toMatchObject({ posted: false, held: true });
    expect(slack.postMessage).not.toHaveBeenCalled();
    expect(slack.logged).toEqual([expect.objectContaining({ action: "slack_held", after: expect.objectContaining({ type: "reply_alert", reason: "Pricing is muted" }) })]);
  });

  it("tells only the account owner and the program owner about a positive reply from a muted or paused program", async () => {
    for (const status of ["muted", "paused"]) {
      slack.postMessage.mockClear();
      expect(await sendReplyAlert(fakeDb(world({ status })), "r1")).toMatchObject({ posted: true, direct: true });
      expect(calls().sort()).toEqual(["ULEAD0009", "UOWNER001"]);
      expect(calls()).not.toContain("C0TEAM0001");
    }
  });

  it("does not lose it when nobody can be reached: it is held and recorded", async () => {
    const w = world({ status: "paused", owner_id: null });
    w.users[0].slack_user_id = null;
    expect(await sendReplyAlert(fakeDb(w), "r1")).toMatchObject({ posted: false, held: true });
    expect(w.slack_posts).toHaveLength(0); // the claim is released so a later run can try again
    expect(slack.logged[0]).toMatchObject({ action: "slack_held" });
  });

  it("respects the program turning the exception off", async () => {
    expect(await sendReplyAlert(fakeDb(world({ status: "muted", always_positive: false })), "r1")).toMatchObject({ held: true });
    expect(slack.postMessage).not.toHaveBeenCalled();
  });
});

describe("account notes and programs", () => {
  it("posts for an active program and is quiet for a muted one", async () => {
    expect(await postAccountNote(fakeDb(world()), "a1", "k1", "Meeting booked")).toMatchObject({ posted: true });
    slack.postMessage.mockClear();
    expect(await postAccountNote(fakeDb(world({ status: "muted" })), "a1", "k2", "Meeting booked")).toMatchObject({ held: true });
    expect(slack.postMessage).not.toHaveBeenCalled();
  });

  it("can be turned off for one program without muting the rest", async () => {
    expect(await postAccountNote(fakeDb(world({ notify: { account_note: false } })), "a1", "k3", "Tracks paused")).toMatchObject({ held: true });
  });
});
