/**
 * The Home dashboard: what needs doing, across everything. Pure, so the page and the tests agree.
 * It answers one question: "what needs me right now?", most urgent first, and says so plainly when the answer is "nothing".
 */

export type Tone = "hot" | "bad" | "warn" | "info";

export type NeedItem = { id: string; kind: "positive_reply" | "replies" | "urgent" | "stalled" | "signals" | "launch"; title: string; detail: string; href: string; tone: Tone; weight: number };

export type HomeInputs = {
  scope: "mine" | "team";
  replies: Array<{ id: string; state: string; classification: string | null; accountId: string | null; accountName: string | null; contactName: string | null; summary: string | null }>;
  urgent: Array<{ id: string; name: string; level: "super_hot" | "hot"; startBy: string; play: string | null }>;
  signalCards: Array<{ id: string; name: string; count: number }>;
  stalled: Array<{ campaignId: string; accountId: string; accountName: string; reason: string; repliesWaiting: number; overdue: number }>;
  owners: Array<{ userId: string; name: string; dueToday: number; overdue: number; replies: number }>;
  draftCampaigns: number;
  send: { ready: number; warn: number; full: number; paused: number };
  pulse: { sent: number; replies: number; positive: number; meetings: number; days: number };
  health: Array<{ id: string; label: string; detail: string | null; href: string; tone: "warn" | "bad" }>;
};

export type WorkRow = { userId: string; name: string; dueToday: number; overdue: number; replies: number; level: "ok" | "warn" | "bad" };

export type HomeModel = {
  needsYou: NeedItem[];
  /** Everything that needs attention, including what the list is not showing. */
  needsTotal: number;
  send: HomeInputs["send"] & { href: string };
  launch: { count: number; href: string };
  workload: WorkRow[];
  pulse: HomeInputs["pulse"];
  health: HomeInputs["health"];
  /** Nothing needs the reader right now. */
  allClear: boolean;
};

export const SHOW_NEEDS = 8;
const plural = (n: number, w: string, p = `${w}s`) => `${n} ${n === 1 ? w : p}`;

/** A person is "stretched" by what is overdue, not by what is due today: today's work is normal. */
export function workLevel(overdue: number): WorkRow["level"] {
  return overdue >= 10 ? "bad" : overdue >= 3 ? "warn" : "ok";
}

export function buildHome(i: HomeInputs): HomeModel {
  const items: NeedItem[] = [];

  // Positive replies come first, one by one: a warm lead should never sit in a count.
  const open = i.replies.filter((r) => r.state === "pending" || r.state === "confirmed");
  for (const r of open.filter((x) => x.classification === "positive")) {
    items.push({
      id: `reply-${r.id}`, kind: "positive_reply", tone: "hot", weight: 100,
      title: `Positive reply from ${r.contactName ?? "a contact"}${r.accountName ? ` at ${r.accountName}` : ""}`,
      detail: r.summary ?? (r.state === "pending" ? "Confirm it and re-plan." : "Re-plan is waiting."),
      href: r.accountId ? `/accounts/${r.accountId}?reply=${r.id}#responses` : "/today",
    });
  }
  const others = open.filter((x) => x.classification !== "positive");
  if (others.length) items.push({ id: "replies", kind: "replies", tone: "warn", weight: 80, title: `${plural(others.length, "reply", "replies")} to confirm or re-plan`, detail: "Replies wait for a person to confirm what they mean.", href: "/today" });

  // Accounts that must start now, hottest first.
  const urgent = [...i.urgent].sort((a, b) => (a.level === b.level ? a.startBy.localeCompare(b.startBy) : a.level === "super_hot" ? -1 : 1));
  for (const u of urgent.slice(0, 3)) {
    items.push({ id: `urgent-${u.id}`, kind: "urgent", tone: "hot", weight: u.level === "super_hot" ? 70 : 60, title: `${u.name} should start by ${u.startBy}`, detail: `${u.level === "super_hot" ? "Super hot" : "Hot"}${u.play ? `, ${u.play}` : ""}. No campaign has launched yet.`, href: `/accounts/${u.id}` });
  }
  if (urgent.length > 3) items.push({ id: "urgent-more", kind: "urgent", tone: "hot", weight: 55, title: `${plural(urgent.length - 3, "more hot account")} to start`, detail: "Hot accounts without a launched campaign.", href: "/accounts" });

  // Campaigns that have stopped moving.
  const stalled = [...i.stalled].sort((a, b) => b.repliesWaiting - a.repliesWaiting || b.overdue - a.overdue);
  for (const s of stalled.slice(0, 3)) {
    items.push({ id: `stalled-${s.campaignId}`, kind: "stalled", tone: "bad", weight: 50 + Math.min(9, s.overdue), title: `${s.accountName} has stalled`, detail: s.reason, href: `/accounts/${s.accountId}` });
  }
  if (stalled.length > 3) items.push({ id: "stalled-more", kind: "stalled", tone: "bad", weight: 45, title: `${plural(stalled.length - 3, "more campaign")} stalled`, detail: "Overdue more than 2 days, or a reply not re-planned in 24 hours.", href: "/team?drill=stalled" });

  if (i.signalCards.length) items.push({ id: "signals", kind: "signals", tone: "info", weight: 30, title: `${plural(i.signalCards.length, "account")} with new signals`, detail: "The plan was written before these arrived. Decide whether to re-plan.", href: "/today" });
  if (i.draftCampaigns) items.push({ id: "launch", kind: "launch", tone: "info", weight: 20, title: `${plural(i.draftCampaigns, "draft campaign")} ready to review and launch`, detail: "Select several and launch them in one go.", href: "/accounts" });

  items.sort((a, b) => b.weight - a.weight || a.title.localeCompare(b.title));

  const workload = i.owners
    .map((o): WorkRow => ({ ...o, level: workLevel(o.overdue) }))
    .filter((o) => o.dueToday || o.overdue || o.replies)
    .sort((a, b) => b.overdue - a.overdue || b.dueToday - a.dueToday || a.name.localeCompare(b.name));

  const sendAttention = i.send.warn + i.send.full + i.send.paused;
  return {
    needsYou: items.slice(0, SHOW_NEEDS),
    needsTotal: items.length,
    send: { ...i.send, href: "/send-queue" },
    launch: { count: i.draftCampaigns, href: "/accounts" },
    workload,
    pulse: i.pulse,
    health: i.health,
    allClear: !items.length && !i.send.ready && !sendAttention && !i.health.length,
  };
}
