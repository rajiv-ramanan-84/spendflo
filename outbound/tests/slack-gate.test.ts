import { describe, expect, it } from "vitest";
import { decideNotice, type GateProgram } from "@/lib/slack/gate";

const prog = (o: Partial<GateProgram> = {}): GateProgram => ({ name: "Pricing", status: "active", muted_until: null, notify: {}, always_positive: true, slack_channel_id: null, ...o });
const now = new Date("2026-12-28T10:00:00Z");

describe("the Slack gate", () => {
  it("holds everything when the type is off for everyone", () => {
    expect(decideNotice({ type: "reply_alert", globalOn: false, program: prog(), positive: true, now })).toEqual({ action: "hold", reason: "Turned off in Settings" });
  });

  it("posts normally when the program is active, to its own channel if it has one", () => {
    expect(decideNotice({ type: "account_note", globalOn: true, program: prog(), now })).toEqual({ action: "post", channel: null });
    expect(decideNotice({ type: "account_note", globalOn: true, program: prog({ slack_channel_id: "C0PRICING1" }), now })).toEqual({ action: "post", channel: "C0PRICING1" });
    expect(decideNotice({ type: "morning", globalOn: true, program: null, now })).toEqual({ action: "post", channel: null });
  });

  it("holds a muted program's messages, and a snooze that has ended posts again", () => {
    expect(decideNotice({ type: "account_note", globalOn: true, program: prog({ status: "muted", muted_until: "2026-12-30T00:00:00Z" }), now }).action).toBe("hold");
    expect(decideNotice({ type: "account_note", globalOn: true, program: prog({ status: "muted", muted_until: "2026-12-28T09:00:00Z" }), now }).action).toBe("post");
  });

  it("holds a paused program's messages too: pause includes mute", () => {
    expect(decideNotice({ type: "account_note", globalOn: true, program: prog({ status: "paused" }), now })).toMatchObject({ action: "hold", reason: "Pricing is paused" });
  });

  it("still tells the owners about a positive reply, directly, while muted or paused", () => {
    for (const status of ["muted", "paused"]) {
      expect(decideNotice({ type: "reply_alert", globalOn: true, program: prog({ status }), positive: true, now }).action).toBe("direct");
    }
  });

  it("does not make an exception for other replies, or when the program turned the exception off", () => {
    expect(decideNotice({ type: "reply_alert", globalOn: true, program: prog({ status: "muted" }), positive: false, now }).action).toBe("hold");
    expect(decideNotice({ type: "reply_alert", globalOn: true, program: prog({ status: "muted", always_positive: false }), positive: true, now }).action).toBe("hold");
  });

  it("lets a program turn off one type and keep the rest", () => {
    const p = prog({ notify: { account_note: false } });
    expect(decideNotice({ type: "account_note", globalOn: true, program: p, now })).toMatchObject({ action: "hold" });
    expect(decideNotice({ type: "reply_alert", globalOn: true, program: p, positive: false, now }).action).toBe("post");
    // A type turned off for the program but a positive reply type left on is unaffected.
    expect(decideNotice({ type: "reply_alert", globalOn: true, program: prog({ notify: { reply_alert: false } }), positive: true, now }).action).toBe("direct");
  });
});
