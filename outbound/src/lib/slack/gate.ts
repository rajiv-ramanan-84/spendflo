import { effectiveStatus } from "@/lib/programs/status";

/**
 * The one rule every Slack post goes through. Pure, so it is tested.
 *
 *  1. Switched off for everyone in Settings: nothing goes.
 *  2. The account is in a program that is muted, paused, or has this message type turned off: it is held,
 *     with one exception. A positive reply still reaches the account owner and the program owner directly
 *     (not the channel), unless the program says otherwise.
 *  3. Otherwise it posts, to the program's own channel when it has one.
 * Held messages are never lost: the caller records them in the activity log.
 */

export type NoticeType = "morning" | "reply_alert" | "account_note" | "sending" | "playbook";

export type GateProgram = {
  name: string;
  status: string;
  muted_until: string | null;
  notify: Record<string, boolean> | null;
  always_positive: boolean;
  slack_channel_id: string | null;
};

export type Decision =
  | { action: "post"; channel: string | null }
  | { action: "direct"; reason: string }
  | { action: "hold"; reason: string };

export function decideNotice(i: { type: NoticeType; globalOn: boolean; program: GateProgram | null; positive?: boolean; now?: Date }): Decision {
  if (!i.globalOn) return { action: "hold", reason: "Turned off in Settings" };
  const p = i.program;
  if (!p) return { action: "post", channel: null };
  const eff = effectiveStatus(p, i.now);
  const typeOff = p.notify?.[i.type] === false;
  if (eff === "active" && !typeOff) return { action: "post", channel: p.slack_channel_id };
  const why = eff === "paused" ? `${p.name} is paused` : eff === "muted" ? `${p.name} is muted` : `${p.name} has ${i.type.replace("_", " ")} alerts turned off`;
  if (i.type === "reply_alert" && i.positive && p.always_positive) return { action: "direct", reason: why };
  return { action: "hold", reason: why };
}
