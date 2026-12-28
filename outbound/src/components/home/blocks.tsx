import Link from "next/link";
import { ArrowUpRight, Check, ChevronRight, Flame, Inbox, MessageSquareReply, Rocket, Send, ShieldAlert, Sparkles, TriangleAlert } from "lucide-react";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/cn";
import type { HomeModel, NeedItem, Tone } from "@/lib/home/model";

const TONE: Record<Tone, { dot: string; chip: string }> = {
  hot: { dot: "bg-emerald-500", chip: "bg-emerald-50 text-emerald-800" },
  bad: { dot: "bg-rose-500", chip: "bg-rose-50 text-rose-800" },
  warn: { dot: "bg-amber-500", chip: "bg-amber-50 text-amber-800" },
  info: { dot: "bg-sky-500", chip: "bg-sky-50 text-sky-800" },
};

const ICON: Record<NeedItem["kind"], typeof Flame> = { positive_reply: Sparkles, replies: MessageSquareReply, urgent: Flame, stalled: TriangleAlert, signals: Inbox, launch: Rocket };

/** The one list that answers "what needs me right now?", most urgent first. */
export function NeedsYou({ m }: { m: HomeModel }) {
  const hidden = m.needsTotal - m.needsYou.length;
  return (
    <Card className="overflow-hidden">
      <div className="flex items-center justify-between px-5 pt-5">
        <div>
          <h2 className="text-[15px] font-semibold">Needs you now</h2>
          <p className="mt-0.5 text-sm text-ink-500">Most urgent first. Each one opens what to do.</p>
        </div>
        {m.needsTotal ? <span className="rounded-full bg-ink-900 px-2.5 py-1 text-xs font-semibold tabular-nums text-white">{m.needsTotal}</span> : null}
      </div>
      {m.needsYou.length ? (
        <ul className="mt-3 divide-y divide-line border-t border-line">
          {m.needsYou.map((n) => {
            const Icon = ICON[n.kind];
            return (
              <li key={n.id}>
                <Link href={n.href} className="group flex items-center gap-3 px-5 py-3 hover:bg-canvas">
                  <span className={cn("grid h-8 w-8 shrink-0 place-items-center rounded-full", TONE[n.tone].chip)}><Icon size={15} /></span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-ink-900">{n.title}</span>
                    <span className="block truncate text-xs text-ink-500">{n.detail}</span>
                  </span>
                  <ChevronRight size={16} className="shrink-0 text-ink-300 group-hover:text-brand-500" />
                </Link>
              </li>
            );
          })}
        </ul>
      ) : (
        <div className="px-5 pb-8 pt-6 text-center">
          <span className="mx-auto grid h-10 w-10 place-items-center rounded-full bg-emerald-50 text-emerald-600"><Check size={20} /></span>
          <p className="mt-3 text-sm font-medium">Nothing is waiting on you</p>
          <p className="mt-1 text-sm text-ink-500">No replies to confirm, no stalled campaigns, no hot accounts to start.</p>
        </div>
      )}
      {hidden > 0 ? <div className="border-t border-line px-5 py-2.5 text-xs text-ink-500">{hidden} more below the fold. Work through these first.</div> : null}
    </Card>
  );
}

function Big({ n, label }: { n: number; label: string }) {
  return <div><div className="text-3xl font-semibold tabular-nums leading-none">{n}</div><div className="mt-1 text-xs text-ink-500">{label}</div></div>;
}

/** Emails ready to go, and whether any inbox is in the way. */
export function SendToday({ m }: { m: HomeModel }) {
  const s = m.send;
  const issues = [s.full ? `${s.full} ${s.full === 1 ? "inbox is" : "inboxes are"} at the daily limit` : null, s.warn ? `${s.warn} past the warning level` : null, s.paused ? `${s.paused} paused` : null].filter(Boolean);
  return (
    <Card className="p-5">
      <div className="flex items-start justify-between">
        <h2 className="text-[15px] font-semibold">Send today</h2>
        <Send size={16} className="text-ink-300" />
      </div>
      <div className="mt-4"><Big n={s.ready} label={s.ready === 1 ? "email ready to send" : "emails ready to send"} /></div>
      {issues.length ? (
        <p className="mt-3 flex items-start gap-1.5 text-xs text-amber-800"><ShieldAlert size={14} className="mt-0.5 shrink-0" /> {issues.join(", ")}</p>
      ) : <p className="mt-3 text-xs text-ink-500">Every inbox has room.</p>}
      <Link href={s.href} className="mt-4 inline-flex items-center gap-1 text-sm font-medium text-brand-700 hover:underline">Open the send queue <ArrowUpRight size={14} /></Link>
    </Card>
  );
}

/** Drafts waiting for a launch decision. */
export function LaunchReady({ m }: { m: HomeModel }) {
  return (
    <Card className="p-5">
      <div className="flex items-start justify-between">
        <h2 className="text-[15px] font-semibold">Ready to launch</h2>
        <Rocket size={16} className="text-ink-300" />
      </div>
      <div className="mt-4"><Big n={m.launch.count} label={m.launch.count === 1 ? "draft campaign" : "draft campaigns"} /></div>
      <p className="mt-3 text-xs text-ink-500">{m.launch.count ? "Tick several on Accounts and launch them together." : "Nothing is waiting for a launch decision."}</p>
      <Link href={m.launch.href} className="mt-4 inline-flex items-center gap-1 text-sm font-medium text-brand-700 hover:underline">Review on Accounts <ArrowUpRight size={14} /></Link>
    </Card>
  );
}

/** The last seven days in four numbers. */
export function Pulse({ m }: { m: HomeModel }) {
  const p = m.pulse;
  const tiles = [{ label: "Emails sent", v: p.sent }, { label: "Replies", v: p.replies }, { label: "Positive", v: p.positive, hot: true }, { label: "Meetings", v: p.meetings, hot: true }];
  return (
    <Card className="p-5">
      <h2 className="text-[15px] font-semibold">Last {p.days} days</h2>
      <div className="mt-4 grid grid-cols-2 gap-4">
        {tiles.map((t) => (
          <div key={t.label}>
            <div className={cn("text-2xl font-semibold tabular-nums", t.hot && t.v ? "text-emerald-700" : "text-ink-900")}>{t.v}</div>
            <div className="text-xs text-ink-500">{t.label}</div>
          </div>
        ))}
      </div>
    </Card>
  );
}

/** Who is carrying what. Overdue decides the colour; due today is just the day's load. */
export function Workload({ m }: { m: HomeModel }) {
  const max = Math.max(1, ...m.workload.map((w) => w.dueToday + w.overdue));
  return (
    <Card className="p-5">
      <div className="flex items-start justify-between">
        <div>
          <h2 className="text-[15px] font-semibold">Team workload</h2>
          <p className="mt-0.5 text-sm text-ink-500">Due today and overdue, per person.</p>
        </div>
        <Link href="/team" className="text-sm font-medium text-brand-700 hover:underline">Command Center</Link>
      </div>
      {m.workload.length ? (
        <ul className="mt-4 space-y-3">
          {m.workload.map((w) => (
            <li key={w.userId} className="text-sm">
              <div className="flex items-baseline justify-between gap-3">
                <span className="font-medium">{w.name}</span>
                <span className="text-xs tabular-nums text-ink-500">{w.dueToday} due today{w.overdue ? <span className={cn("ml-2 font-medium", w.level === "bad" ? "text-rose-700" : w.level === "warn" ? "text-amber-700" : "text-ink-700")}>{w.overdue} overdue</span> : null}{w.replies ? `, ${w.replies} ${w.replies === 1 ? "reply" : "replies"}` : ""}</span>
              </div>
              <div className="mt-1.5 flex h-2 overflow-hidden rounded-full bg-canvas" aria-hidden>
                <div className="bg-brand-500" style={{ width: `${(w.dueToday / max) * 100}%` }} />
                <div className={w.level === "bad" ? "bg-rose-500" : w.level === "warn" ? "bg-amber-500" : "bg-ink-300"} style={{ width: `${(w.overdue / max) * 100}%` }} />
              </div>
            </li>
          ))}
        </ul>
      ) : <p className="mt-4 text-sm text-ink-500">Nobody has anything due or overdue.</p>}
    </Card>
  );
}

/** Only what is wrong. When all is well it is one quiet line. */
export function Health({ m }: { m: HomeModel }) {
  return (
    <Card className="p-5">
      <h2 className="text-[15px] font-semibold">Health</h2>
      {m.health.length ? (
        <ul className="mt-3 divide-y divide-line">
          {m.health.map((h) => (
            <li key={h.id}>
              <Link href={h.href} className="group flex items-center gap-3 py-2.5 text-sm">
                <span className={cn("h-2 w-2 shrink-0 rounded-full", h.tone === "bad" ? "bg-rose-500" : "bg-amber-500")} />
                <span className="min-w-0 flex-1"><span className="font-medium">{h.label}</span>{h.detail ? <span className="text-ink-500"> · {h.detail}</span> : null}</span>
                <ChevronRight size={15} className="text-ink-300 group-hover:text-brand-500" />
              </Link>
            </li>
          ))}
        </ul>
      ) : <p className="mt-3 flex items-center gap-2 text-sm text-ink-500"><span className="h-2 w-2 rounded-full bg-emerald-500" /> Sync, inboxes, Slack and integrations are all healthy.</p>}
    </Card>
  );
}
