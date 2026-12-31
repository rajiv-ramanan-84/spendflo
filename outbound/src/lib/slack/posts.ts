import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { addDays, todayIn } from "@/lib/calendar/dates";
import { invalidReasons } from "@/lib/calendar/working-calendar";
import { isPastPostTime, teamDayOff } from "./schedule";
import { loadCalendarContext } from "@/lib/calendar/context";
import { loadToday } from "@/lib/data/today";
import { postMessage, slackConfigured } from "./client";
import { alertWorthy, bulkFinishedMessage, inboxCappedMessage, inboxPausedMessage, morningParent, personThread, replyAlert, type Person } from "./messages";
import { decideNotice, type NoticeType } from "./gate";
import { programOfAccount } from "@/lib/programs/service";
import { effectiveStatus } from "@/lib/programs/status";
import { logActivity } from "@/lib/activity/log";

/**
 * Posts to #outbound-command. Every post is claimed in slack_posts first, so
 * a cron retry or a second server never posts twice. A failed post releases
 * its claim so the next run can try again.
 */

type Settings = { slack_channel_id: string | null; slack_post_times: { morning?: string; timezone?: string }; slack_posts_enabled: Record<string, boolean> };

async function settings(db: SupabaseClient) {
  const { data } = await db.from("app_settings").select("slack_channel_id, slack_post_times, slack_posts_enabled").single();
  const s = data as Settings | null;
  return { channel: s?.slack_channel_id || process.env.SLACK_CHANNEL_ID || null, times: s?.slack_post_times ?? {}, enabled: s?.slack_posts_enabled ?? {} };
}

export function appUrl() {
  return (process.env.NEXT_PUBLIC_SITE_URL || "http://localhost:3000").replace(/\/$/, "");
}

/** Claims a post slot. Returns the existing row if it was already posted, or null if another run holds it. */
async function claim(db: SupabaseClient, key: { post_type: string; for_date: string; user_id?: string | null; dedupe_key?: string }) {
  const row = { post_type: key.post_type, for_date: key.for_date, user_id: key.user_id ?? null, dedupe_key: key.dedupe_key ?? "" };
  const { data, error } = await db.from("slack_posts").insert(row).select("id").single();
  if (!error) return { id: data.id as string, fresh: true, ts: null as string | null };
  if (error.code !== "23505") throw new Error(error.message);
  let q = db.from("slack_posts").select("id, channel_ts").eq("post_type", row.post_type).eq("for_date", row.for_date).eq("dedupe_key", row.dedupe_key);
  q = row.user_id ? q.eq("user_id", row.user_id) : q.is("user_id", null);
  const { data: existing } = await q.maybeSingle();
  return { id: existing?.id as string, fresh: false, ts: (existing?.channel_ts as string | null) ?? null };
}

async function send(db: SupabaseClient, claimId: string, channel: string, msg: { text: string; blocks: unknown[] }, threadTs?: string) {
  const r = await postMessage(channel, msg, threadTs);
  if (!r.ok) {
    await db.from("slack_posts").delete().eq("id", claimId);
    return { ok: false as const, error: r.error };
  }
  await db.from("slack_posts").update({ channel_ts: r.ts }).eq("id", claimId);
  return { ok: true as const, ts: r.ts };
}

/** A message the gate held is not lost: it is recorded against the account so anyone can see what was quiet and why. */
async function recordHeld(db: SupabaseClient, type: NoticeType, accountId: string, reason: string, detail?: Record<string, unknown>) {
  if (reason === "Turned off in Settings") return;
  await logActivity(db, { entityType: "account", entityId: accountId, action: "slack_held", actorId: null, after: { type, reason, ...detail } });
}

/** Direct messages to the account owner and the program owner. Returns how many went out. */
async function sendDirect(db: SupabaseClient, recipients: Array<string | null | undefined>, msg: { text: string; blocks: unknown[] }) {
  let n = 0;
  for (const id of [...new Set(recipients.filter((x): x is string => !!x))]) if ((await postMessage(id, msg)).ok) n++;
  return n;
}

/** Replies received in the window that Slack stayed quiet about because their program is muted or paused. */
async function heldReplyCount(db: SupabaseClient, fromIso: string, toIso: string, now: Date) {
  const { data: progs } = await db.from("programs").select("id, status, muted_until").in("status", ["muted", "paused"]).is("deleted_at", null);
  const quiet = (progs ?? []).filter((p) => effectiveStatus(p as { status: string; muted_until: string | null }, now) !== "active").map((p) => p.id as string);
  if (!quiet.length) return 0;
  const { data: accts } = await db.from("accounts").select("id").in("program_id", quiet).limit(5000);
  const ids = (accts ?? []).map((a) => a.id as string);
  let n = 0;
  for (let i = 0; i < ids.length; i += 150) {
    const { count } = await db.from("responses").select("id", { count: "exact", head: true }).in("account_id", ids.slice(i, i + 150)).gte("received_at", fromIso).lt("received_at", toIso).neq("state", "dismissed").not("classification", "in", "(auto_reply,bounce)");
    n += count ?? 0;
  }
  return n;
}

/**
 * Morning plan: team totals, then one thread reply per person. Safe to call
 * every 15 minutes: it waits for the post time, skips weekends, team
 * holidays and quiet periods, and posts once per day.
 */
export async function runMorningPost(db: SupabaseClient, opts: { now?: Date; force?: boolean } = {}) {
  const now = opts.now ?? new Date();
  const s = await settings(db);
  const tz = s.times.timezone ?? "Asia/Kolkata";
  const today = todayIn(tz, now);
  if (!s.enabled.morning) return { posted: false, reason: "Morning post is turned off in Settings" };
  if (!slackConfigured() || !s.channel) return { posted: false, reason: "Slack is not connected (bot token and channel)" };
  if (!opts.force && !isPastPostTime(now, s.times.morning ?? "08:30", tz)) return { posted: false, reason: `Waiting for ${s.times.morning ?? "08:30"}` };

  const year = Number(today.slice(0, 4));
  const ctx = await loadCalendarContext(db, [year - 1, year, year + 1]);
  const off = teamDayOff(today, ctx);
  if (off.length) return { posted: false, reason: `Not a working day (${off.join(", ")})` };

  const parentClaim = await claim(db, { post_type: "morning", for_date: today });
  if (!parentClaim.fresh && !parentClaim.ts) return { posted: false, reason: "Another run is posting" };

  const { data: users } = await db.from("users").select("id, name, slack_user_id, google_token_status").eq("active", true).order("name");
  let parentTs = parentClaim.ts;
  if (!parentTs) {
    const team = await loadToday(db, { userId: null, scope: "team", today, ctx });
    const yStart = `${addDays(today, -1)}T00:00:00`;
    const tStart = `${today}T00:00:00`;
    const heldReplies = await heldReplyCount(db, yStart, tStart, now).catch(() => 0);
    const [{ count: newDrafts }, { count: meetings }, { count: replies }] = await Promise.all([
      db.from("campaigns").select("id", { count: "exact", head: true }).eq("status", "draft").gte("created_at", yStart).is("deleted_at", null),
      db.from("campaigns").select("id", { count: "exact", head: true }).eq("status", "meeting_booked").gte("updated_at", yStart).lt("updated_at", tStart),
      db.from("responses").select("id", { count: "exact", head: true }).gte("received_at", yStart).lt("received_at", tStart).neq("state", "dismissed").not("classification", "in", "(auto_reply,bounce)"),
    ]);
    const label = new Date(`${today}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric", timeZone: "UTC" });
    const r = await send(db, parentClaim.id, s.channel, morningParent(label, {
      dueToday: team.header.dueToday, repliesWaiting: team.header.replies, overdue: team.header.overdue,
      newDrafts: newDrafts ?? 0, meetingsYesterday: meetings ?? 0, repliesYesterday: replies ?? 0, heldReplies,
    }, appUrl()));
    if (!r.ok) return { posted: false, reason: `Slack refused the post: ${r.error}` };
    parentTs = r.ts;
  }

  const threads: string[] = [];
  for (const u of users ?? []) {
    if (invalidReasons(today, { assigneeId: u.id }, ctx).includes("assignee_out_of_office")) continue;
    const c = await claim(db, { post_type: "morning", for_date: today, user_id: u.id });
    if (!c.fresh) continue;
    const mine = await loadToday(db, { userId: u.id, scope: "mine", today, ctx });
    const due = mine.steps.filter((x) => x.bucket === "today");
    const r = await send(db, c.id, s.channel, personThread({
      person: { name: u.name, slackUserId: u.slack_user_id },
      dueToday: due.length,
      overdue: mine.header.overdue,
      replies: mine.header.replies,
      byChannel: { email: due.filter((x) => x.channel === "email").length, linkedin: due.filter((x) => x.channel.startsWith("linkedin")).length, call: due.filter((x) => x.channel === "call").length },
      focus: mine.focus.map((f) => ({ id: f.id, name: f.name, reason: f.reasons[0] ?? null })),
      needsReconnect: u.google_token_status === "expired",
    }, appUrl()), parentTs!);
    if (r.ok) threads.push(u.name);
  }
  return { posted: true, today, threads };
}

/** Reply alert, once per response. Never throws: Slack being down must not block a confirm. */
export async function sendReplyAlert(db: SupabaseClient, responseId: string) {
  try {
    const s = await settings(db);
    if (!slackConfigured() || !s.channel) return { posted: false };
    const { data: r } = await db.from("responses").select("id, account_id, contact_id, track_id, classification, summary, channel, source, state").eq("id", responseId).single();
    if (!r?.account_id || r.state === "dismissed" || !alertWorthy(r.classification)) return { posted: false };
    const [{ data: a }, { data: c }, { data: t }, program] = await Promise.all([
      db.from("accounts").select("id, name, owner_id").eq("id", r.account_id).single(),
      r.contact_id ? db.from("contacts").select("full_name, persona").eq("id", r.contact_id).single() : Promise.resolve({ data: null }),
      r.track_id ? db.from("contact_tracks").select("persona").eq("id", r.track_id).single() : Promise.resolve({ data: null }),
      programOfAccount(db, r.account_id as string).catch(() => null),
    ]);
    const decision = decideNotice({ type: "reply_alert", globalOn: !!s.enabled.reply_alert, program, positive: r.classification === "positive" });
    if (decision.action === "hold") { await recordHeld(db, "reply_alert", a!.id, decision.reason, { responseId, classification: r.classification }); return { posted: false, held: true }; }
    const { data: owner } = a?.owner_id ? await db.from("users").select("name, slack_user_id").eq("id", a.owner_id).single() : { data: null };
    const cl = await claim(db, { post_type: "reply_alert", for_date: todayIn(), dedupe_key: responseId });
    if (!cl.fresh) return { posted: false };
    const msg = replyAlert({
      responseId, accountId: a!.id, accountName: a!.name, contactName: c?.full_name ?? null, persona: t?.persona ?? c?.persona ?? null,
      classification: r.classification, summary: r.summary, channel: r.channel, source: r.source,
      owner: owner ? ({ name: owner.name, slackUserId: owner.slack_user_id } satisfies Person) : null,
    }, appUrl());
    if (decision.action === "direct") {
      // Quiet program, positive reply: the account owner and the program owner hear about it, the channel does not.
      const { data: po } = program?.owner_id ? await db.from("users").select("slack_user_id").eq("id", program.owner_id).maybeSingle() : { data: null };
      const sent = await sendDirect(db, [owner?.slack_user_id as string | null, po?.slack_user_id as string | null], { ...msg, text: `${msg.text} (${decision.reason}, so only you are told)` });
      if (!sent) { await db.from("slack_posts").delete().eq("id", cl.id); await recordHeld(db, "reply_alert", a!.id, `${decision.reason}, and no one with a Slack ID to tell`, { responseId }); return { posted: false, held: true }; }
      await logActivity(db, { entityType: "account", entityId: a!.id, action: "slack_direct", actorId: null, after: { type: "reply_alert", reason: decision.reason, responseId } });
      return { posted: true, direct: true };
    }
    const sent = await send(db, cl.id, decision.channel ?? s.channel, msg);
    return { posted: sent.ok };
  } catch (e) {
    console.error("Slack reply alert failed:", e);
    return { posted: false };
  }
}

/** A one-line update about an account (tracks paused, meeting booked), once per key. Never throws. */
export async function postAccountNote(db: SupabaseClient, accountId: string, key: string, text: string) {
  try {
    const s = await settings(db);
    if (!slackConfigured() || !s.channel) return { posted: false };
    const { data: a } = await db.from("accounts").select("id, name, owner_id").eq("id", accountId).single();
    if (!a) return { posted: false };
    const decision = decideNotice({ type: "account_note", globalOn: s.enabled.account_note !== false, program: await programOfAccount(db, accountId).catch(() => null) });
    if (decision.action !== "post") { if (decision.action === "hold") await recordHeld(db, "account_note", a.id, decision.reason, { text }); return { posted: false, held: true }; }
    const { data: owner } = a.owner_id ? await db.from("users").select("name, slack_user_id").eq("id", a.owner_id).single() : { data: null };
    const cl = await claim(db, { post_type: "account_note", for_date: todayIn(), dedupe_key: key });
    if (!cl.fresh) return { posted: false };
    const who = owner ? (owner.slack_user_id ? `<@${owner.slack_user_id}>` : owner.name) : "";
    const link = `${appUrl()}/accounts/${a.id}`;
    const r = await send(db, cl.id, decision.channel ?? s.channel, { text: `${a.name}: ${text}`, blocks: [{ type: "section", text: { type: "mrkdwn", text: `*<${link}|${a.name.replace(/[<>&]/g, "")}>* · ${text}${who ? ` ${who}` : ""}` } }] });
    return { posted: r.ok };
  } catch (e) {
    console.error("Slack account note failed:", e);
    return { posted: false };
  }
}

// ---------------------------------------------------------------------------------------------------
// Sending alerts. All three share one switch (Settings, Slack, Sending alerts) and never throw.
// ---------------------------------------------------------------------------------------------------

/** The people who run an inbox: the ones who can resume it. Their own Gmail has just one. */
async function inboxPeople(db: SupabaseClient, mailboxId: string | null, email: string): Promise<Person[]> {
  const ids = new Set<string>();
  if (mailboxId) {
    const [{ data: mb }, { data: ops }] = await Promise.all([
      db.from("mailboxes").select("writes_as_user_id, connected_by").eq("id", mailboxId).maybeSingle(),
      db.from("mailbox_operators").select("user_id").eq("mailbox_id", mailboxId),
    ]);
    for (const x of [mb?.writes_as_user_id, mb?.connected_by, ...(ops ?? []).map((o) => o.user_id)]) if (x) ids.add(x as string);
  } else {
    const { data: u } = await db.from("users").select("id").ilike("email", email).maybeSingle();
    if (u?.id) ids.add(u.id as string);
  }
  if (!ids.size) return [];
  const { data } = await db.from("users").select("name, slack_user_id").in("id", [...ids]).eq("active", true);
  return (data ?? []).map((u) => ({ name: u.name as string, slackUserId: (u.slack_user_id as string | null) ?? null }));
}

/** An inbox stopped by the bounce check. Once per inbox per day. */
export async function postInboxPaused(db: SupabaseClient, i: { mailboxId: string; email: string; reason: string | null }) {
  try {
    const s = await settings(db);
    if (!slackConfigured() || !s.channel) return { posted: false };
    if (decideNotice({ type: "sending", globalOn: s.enabled.sending !== false, program: null }).action !== "post") return { posted: false, held: true };
    const cl = await claim(db, { post_type: "inbox_paused", for_date: todayIn(), dedupe_key: i.mailboxId });
    if (!cl.fresh) return { posted: false };
    const r = await send(db, cl.id, s.channel, inboxPausedMessage({ email: i.email, reason: i.reason, operators: await inboxPeople(db, i.mailboxId, i.email) }, appUrl()));
    return { posted: r.ok };
  } catch (e) {
    console.error("Slack inbox alert failed:", e);
    return { posted: false };
  }
}

/** An inbox used up today's limit. Once per inbox per day. */
export async function postInboxCapped(db: SupabaseClient, i: { mailboxId: string | null; email: string; sent: number; max: number }) {
  try {
    const s = await settings(db);
    if (!slackConfigured() || !s.channel) return { posted: false };
    if (decideNotice({ type: "sending", globalOn: s.enabled.sending !== false, program: null }).action !== "post") return { posted: false, held: true };
    const cl = await claim(db, { post_type: "inbox_capped", for_date: todayIn(), dedupe_key: i.email.toLowerCase() });
    if (!cl.fresh) return { posted: false };
    const r = await send(db, cl.id, s.channel, inboxCappedMessage({ email: i.email, sent: i.sent, max: i.max, operators: await inboxPeople(db, i.mailboxId, i.email) }, appUrl()));
    return { posted: r.ok };
  } catch (e) {
    console.error("Slack inbox cap alert failed:", e);
    return { posted: false };
  }
}

/** Tells the person who queued a bulk send that it is done. Direct message when they have a Slack ID, else the channel. */
export async function postBulkFinished(db: SupabaseClient, i: { userId: string; batchKey: string; sent: number; failed: number; cancelled: number }) {
  try {
    const s = await settings(db);
    if (!slackConfigured()) return { posted: false };
    if (decideNotice({ type: "sending", globalOn: s.enabled.sending !== false, program: null }).action !== "post") return { posted: false, held: true };
    const { data: u } = await db.from("users").select("name, slack_user_id").eq("id", i.userId).maybeSingle();
    if (!u) return { posted: false };
    const cl = await claim(db, { post_type: "bulk_finished", for_date: todayIn(), dedupe_key: `${i.userId}:${i.batchKey}` });
    if (!cl.fresh) return { posted: false };
    const msg = bulkFinishedMessage({ person: { name: u.name as string, slackUserId: (u.slack_user_id as string | null) ?? null }, sent: i.sent, failed: i.failed, cancelled: i.cancelled }, appUrl());
    const to = (u.slack_user_id as string | null) || s.channel;
    if (!to) { await db.from("slack_posts").delete().eq("id", cl.id); return { posted: false }; }
    const r = await send(db, cl.id, to, msg);
    return { posted: r.ok };
  } catch (e) {
    console.error("Slack bulk finished failed:", e);
    return { posted: false };
  }
}

/** A program playbook was sent for approval. Goes to the program's channel (or the team's), naming who can approve. Never throws. */
export async function postPlaybookSubmitted(db: SupabaseClient, i: { programId: string; title: string; versionNo: number; byName: string }) {
  try {
    const s = await settings(db);
    if (!slackConfigured() || !s.channel) return { posted: false };
    const { data: p } = await db.from("programs").select("id, name, status, muted_until, notify, always_positive, slack_channel_id, owner_id").eq("id", i.programId).maybeSingle();
    if (!p) return { posted: false };
    const decision = decideNotice({ type: "playbook", globalOn: s.enabled.playbook !== false, program: p as never });
    // A paused or muted program does not get pinged, but an approval is still waiting in Settings.
    if (decision.action !== "post") return { posted: false, held: true };
    const { data: owner } = p.owner_id ? await db.from("users").select("name, slack_user_id").eq("id", p.owner_id).maybeSingle() : { data: null };
    const cl = await claim(db, { post_type: "playbook_submitted", for_date: todayIn(), dedupe_key: `${i.programId}:${i.versionNo}` });
    if (!cl.fresh) return { posted: false };
    const who = owner ? (owner.slack_user_id ? `<@${owner.slack_user_id}>` : owner.name) : "A manager";
    const link = `${appUrl()}/settings/programs/${p.id}`;
    const name = String(p.name).replace(/[<>&]/g, "");
    const r = await send(db, cl.id, decision.channel ?? s.channel, { text: `Playbook waiting for approval: ${p.name}`, blocks: [
      { type: "section", text: { type: "mrkdwn", text: `:memo: *${name}* has a new playbook (v${i.versionNo}, ${i.title.replace(/[<>&]/g, "")}) from ${i.byName.replace(/[<>&]/g, "")}. ${who}, someone other than the author needs to read and approve it before it guides any drafts.` } },
      { type: "context", elements: [{ type: "mrkdwn", text: `<${link}|Open the program>` }] },
    ] });
    return { posted: r.ok };
  } catch (e) {
    console.error("Slack playbook note failed:", e);
    return { posted: false };
  }
}
