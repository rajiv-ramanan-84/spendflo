import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { SessionUser } from "@/lib/auth/session";
import { addDays, todayIn } from "@/lib/calendar/dates";
import { loadCalendarContext } from "@/lib/calendar/context";
import { loadToday } from "@/lib/data/today";
import { computeMetrics } from "@/lib/metrics/compute";
import { loadMetricsSnapshot } from "@/lib/metrics/load";
import { loadHealth } from "@/lib/settings/health-load";
import { needsAttention } from "@/lib/settings/health";
import { allMailboxUsage, inboxesForUser } from "@/lib/sending/usage";
import { buildHome, type HomeModel } from "./model";
import { listPrograms } from "@/lib/programs/service";
import { effectiveStatus, statusLabel } from "@/lib/programs/status";

/**
 * Gathers what the Home dashboard needs from the same sources as Tasks, the Command Center and Settings Overview,
 * so a number here always matches the screen it links to.
 * `userDb` is the signed-in person's client (what Tasks uses); `admin` reads the shared sending and health facts.
 */
export async function loadHome(userDb: SupabaseClient, admin: SupabaseClient, user: SessionUser, scope: "mine" | "team"): Promise<HomeModel> {
  const today = todayIn("Asia/Kolkata");
  const year = Number(today.slice(0, 4));
  const from = addDays(today, -7);
  const mine = scope === "mine";
  const ctx = await loadCalendarContext(userDb, [year, year + 1]);

  const [data, snap, sentRes, draftRes, usage, tiles, programs] = await Promise.all([
    loadToday(userDb, { userId: user.id, scope, today, ctx }),
    loadMetricsSnapshot(userDb, `${from}T00:00:00Z`),
    (() => {
      let q = admin.from("send_log").select("id", { count: "exact", head: true }).gte("sent_at", `${from}T00:00:00Z`);
      if (mine && user.id) q = q.eq("user_id", user.id);
      return q;
    })(),
    (() => {
      let q = admin.from("campaigns").select("id", { count: "exact", head: true }).eq("status", "draft").is("deleted_at", null);
      if (mine && user.id) q = q.eq("owner_id", user.id);
      return q;
    })(),
    mine && user.id ? inboxesForUser(admin, user.id).catch(() => null) : allMailboxUsage(admin).catch(() => null),
    user.role === "member" ? Promise.resolve([]) : loadHealth(admin, user).catch(() => []),
    listPrograms(admin).catch(() => []),
  ]);

  const m = computeMetrics(snap, { ownerId: mine ? user.id : null, from, today, now: new Date() });
  const owned = new Set(snap.accounts.filter((a) => !a.archived && (!mine || a.owner_id === user.id)).map((a) => a.id));
  const positive = snap.responses.filter((r) => r.classification === "positive" && r.state !== "dismissed" && r.account_id && owned.has(r.account_id) && r.received_at.slice(0, 10) >= from).length;

  const readyToSend = data.steps.filter((t) => t.channel === "email" && t.state === "ready" && (t.bucket === "today" || t.bucket === "overdue") && (!mine || t.assignee_id === user.id)).length;
  const live = (usage?.inboxes ?? []).filter((x) => !x.paused);

  return buildHome({
    scope,
    replies: data.replies.map((r) => ({ id: r.id, state: r.state, classification: r.classification, accountId: r.account?.id ?? null, accountName: r.account?.name ?? null, contactName: r.contact?.full_name ?? null, summary: r.summary })),
    urgent: data.urgent.map((u) => ({ id: u.id, name: u.name, level: u.level, startBy: u.startBy, play: u.play })),
    signalCards: data.signalCards.map((s) => ({ id: s.id, name: s.name, count: s.count })),
    stalled: m.stalled.map((s) => ({ campaignId: s.campaignId, accountId: s.accountId, accountName: s.accountName, reason: s.stalledReason ?? "Stalled", repliesWaiting: s.repliesWaiting, overdue: s.overdue })),
    owners: m.owners.map((o) => ({ userId: o.userId, name: o.name, dueToday: o.dueToday, overdue: o.overdue, replies: o.replies })),
    draftCampaigns: draftRes.count ?? 0,
    send: { ready: readyToSend, warn: live.filter((x) => x.state === "warn").length, full: live.filter((x) => x.state === "full").length, paused: (usage?.inboxes ?? []).filter((x) => x.paused).length },
    pulse: { sent: sentRes.count ?? 0, replies: m.kpis.replies, positive, meetings: m.kpis.meetings, days: 7 },
    health: [
      ...(user.role === "member" ? [] : programs).filter((p) => effectiveStatus(p) !== "active").map((p) => ({ id: `program-${p.id}`, label: p.name, detail: statusLabel(p) + (effectiveStatus(p) === "paused" ? ". Nothing sends." : ". Slack is quiet."), href: `/settings/programs/${p.id}`, tone: "warn" as const })),
      ...needsAttention(tiles).map((t) => ({ id: t.id, label: t.label, detail: t.detail ?? t.value, href: t.href, tone: t.tone as "warn" | "bad" })),
    ],
  });
}
