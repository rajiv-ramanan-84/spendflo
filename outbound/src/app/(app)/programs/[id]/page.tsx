import Link from "next/link";
import { notFound } from "next/navigation";
import { ChevronLeft, Settings2, TriangleAlert } from "lucide-react";
import { requireUser } from "@/lib/auth/session";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { todayIn } from "@/lib/calendar/dates";
import { loadProgramDashboard } from "@/lib/programs/dashboard-load";
import { effectiveStatus, statusLabel } from "@/lib/programs/status";
import { PageHeader } from "@/components/ui/page-header";
import { Card, CardHeader } from "@/components/ui/card";
import { CutTable, GoalCard, PersonaTable, Trend } from "@/components/programs/dash-bits";
import { CAMPAIGN_STATUS_LABEL, firstName, fmtDate } from "@/lib/format";
import { cn } from "@/lib/cn";

export const dynamic = "force-dynamic";

const CHIP = { active: "bg-emerald-50 text-emerald-800", muted: "bg-amber-50 text-amber-800", paused: "bg-rose-50 text-rose-800" } as const;
const FUNNEL_COLOR: Record<string, string> = { assigned: "bg-eng-not-contacted", touched: "bg-eng-contacted", connected: "bg-eng-connected", engaged: "bg-eng-replied", meeting: "bg-eng-meeting" };

export default async function ProgramDashboardPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  const { id } = await params;
  const db = await createSupabaseServerClient();
  const today = todayIn();
  const v = await loadProgramDashboard(db, id, today, new Date()).catch(() => null);
  if (!v) notFound();
  const { program, model: d } = v;
  const s = effectiveStatus(program);
  const manager = user.role === "admin" || user.role === "manager";
  const assigned = d.metrics.funnel[0].value;
  const nameOf = new Map<string, string>();
  for (const o of d.metrics.owners) nameOf.set(o.userId, o.name);

  return (
    <div>
      <PageHeader
        eyebrow="Program"
        title={program.name}
        subtitle={[program.description, v.ownerName ? `Owner: ${v.ownerName}` : null, v.startsOn && v.endsOn ? `${fmtDate(v.startsOn)} to ${fmtDate(v.endsOn)}${d.window.daysLeft !== null ? `, ${d.window.daysLeft} days left` : ""}` : "No dates set"].filter(Boolean).join(" · ")}
        action={
          <div className="flex flex-wrap items-center gap-2">
            <span className={cn("rounded-full px-3 py-1 text-sm font-medium", CHIP[s])}>{statusLabel(program)}</span>
            <Link href="/programs" className="inline-flex items-center gap-1 rounded-xl border border-line bg-white px-3 py-2 text-sm font-medium hover:bg-canvas"><ChevronLeft size={15} /> All programs</Link>
            {manager ? <Link href={`/settings/programs/${id}`} className="inline-flex items-center gap-1.5 rounded-xl bg-brand-600 px-3 py-2 text-sm font-medium text-white hover:bg-brand-700"><Settings2 size={15} /> Manage</Link> : null}
          </div>
        }
      />

      {s === "paused" ? <p className="mb-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">This program is paused{program.pause_reason ? `: ${program.pause_reason}` : ""}. Nothing is due or sending, and its campaigns show as paused below.</p> : null}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">{d.goals.map((g) => <GoalCard key={g.key} g={g} />)}</div>
      {d.window.elapsedPct !== null ? <p className="mt-2 text-xs text-ink-400">{d.window.elapsedPct}% of the program&apos;s time has passed. The dark tick on each bar is where today should be. Counts run from the start date.</p> : null}

      <div className="mt-5 grid gap-5 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Card>
          <CardHeader title="Penetration funnel" hint="Accounts at each stage. Engaged means someone replied or met." />
          <div className="grid gap-2.5 p-5">
            {d.metrics.funnel.map((f, i) => {
              const w = assigned ? Math.max(f.value ? 2 : 0, (f.value / assigned) * 100) : 0;
              const prev = i ? d.metrics.funnel[i - 1].value : null;
              return (
                <div key={f.key} className="grid grid-cols-[88px_minmax(0,1fr)_110px] items-center gap-3 text-sm">
                  <span className="font-medium text-ink-700">{f.label}</span>
                  <span className="relative h-7 rounded-[4px] bg-canvas"><span className={cn("absolute inset-y-0 left-0 rounded-[4px]", FUNNEL_COLOR[f.key])} style={{ width: `${w}%` }} /></span>
                  <span className="text-right tabular-nums"><b className="font-semibold">{f.value}</b> <span className="text-ink-400">{prev ? `${Math.round((f.value / prev) * 100)}% of ${d.metrics.funnel[i - 1].label.toLowerCase()}` : ""}</span></span>
                </div>
              );
            })}
          </div>
        </Card>

        <Card>
          <CardHeader title="Needs a decision" hint="What is holding this program back." />
          <ul className="grid gap-2 p-5 text-sm">
            <Row n={d.backlog.notLaunched} label="Accounts with an owner but no campaign yet" good="Everything assigned has launched" />
            <Row n={d.backlog.unassigned} label="Accounts with no owner" good="Every account has an owner" />
            <Row n={d.backlog.stalled} label="Stalled campaigns" good="Nothing stalled" />
            <Row n={d.backlog.pausedCampaigns} label="Paused campaigns" good="No paused campaigns" />
            <Row n={v.sheet.overlaps} label="Companies or people also in another program" good="No overlap with other programs" warn />
          </ul>
        </Card>
      </div>

      <Card className="mt-5">
        <CardHeader title="Last 8 weeks" hint="Replies and meetings by week, with how much was worked." />
        <Trend weeks={d.weekly} />
      </Card>

      <div className="mt-5 grid gap-5 lg:grid-cols-2">
        <Card><CardHeader title="By tier" /><CutTable rows={d.cuts.tier} /></Card>
        <Card><CardHeader title="By play level" hint="How hot the account was when it launched." /><CutTable rows={d.cuts.play} /></Card>
        <Card><CardHeader title="By persona" hint="Who answers. People reached, and the share who replied." /><PersonaTable rows={d.cuts.persona} /></Card>
        <Card>
          <CardHeader title="Reply rate by channel" hint="People who replied on a channel, out of people reached on it." />
          <table className="mt-3 w-full text-sm">
            <tbody className="divide-y divide-line border-t border-line">
              {d.metrics.replyRate.map((r) => (
                <tr key={r.channel}><td className="px-5 py-2.5 capitalize">{r.channel === "linkedin" ? "LinkedIn" : r.channel}</td><td className="px-2 py-2.5 text-right tabular-nums text-ink-500">{r.replied} of {r.contacted}</td><td className="px-5 py-2.5 text-right font-semibold tabular-nums">{r.contacted ? `${r.rate}%` : "–"}</td></tr>
              ))}
            </tbody>
          </table>
        </Card>
        <Card className="lg:col-span-2"><CardHeader title="By owner" /><CutTable rows={d.cuts.owner} /></Card>
      </div>

      <Card className="mt-5">
        <CardHeader title="Campaigns that need you" hint="Replies waiting, stalled and overdue first." />
        {d.metrics.motion.length ? (
          <ul className="mt-3 divide-y divide-line border-t border-line">
            {d.metrics.motion.slice(0, 8).map((m) => (
              <li key={m.campaignId}>
                <Link href={`/accounts/${m.accountId}`} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-5 py-2.5 text-sm hover:bg-brand-50/40 md:grid-cols-[minmax(0,2fr)_minmax(0,2fr)_auto_auto]">
                  <span className="truncate font-medium">{m.accountName}</span>
                  <span className="hidden truncate text-ink-500 md:block">{m.stalledReason ?? (m.repliesWaiting ? `${m.repliesWaiting} reply waiting` : m.overdue ? `${m.overdue} overdue` : `Day ${m.day} of ${m.span}`)}</span>
                  <span className="hidden text-ink-500 md:block">{CAMPAIGN_STATUS_LABEL[m.status]}</span>
                  <span className="text-ink-500">{firstName(nameOf.get(m.ownerId) ?? "")}</span>
                </Link>
              </li>
            ))}
          </ul>
        ) : <p className="px-5 pb-5 pt-3 text-sm text-ink-500">No live campaigns yet.</p>}
      </Card>

      <Card className="mt-5">
        <CardHeader title="Sheet" hint="Where this program's accounts come from." />
        <div className="grid gap-1.5 p-5 text-sm">
          {program.is_default ? <p>Reads the original sheet.</p> : v.source ? (
            <>
              <p>Reads its own sheet, ID code <b>{v.source.idCode}</b>. {v.source.enabled ? "Switched on." : "Switched off."}</p>
              <p className="text-ink-500">{v.source.lastSyncedAt ? `Last sync ${new Date(v.source.lastSyncedAt).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}: ${v.source.lastStatus === "ok" ? "ok" : "failed"}.` : "Not synced yet."}</p>
              {v.source.lastStatus === "failed" && v.source.lastError ? <p className="flex items-start gap-2 text-rose-700"><TriangleAlert size={15} className="mt-0.5 shrink-0" /> {v.source.lastError}</p> : null}
            </>
          ) : <p className="text-ink-500">No sheet connected. Accounts are added by hand or moved in from another program.{manager ? " Connect one under Manage." : ""}</p>}
          {v.sheet.open !== null ? <p className="text-ink-500">{v.sheet.open} open item{v.sheet.open === 1 ? "" : "s"} in Data quality for this sheet.</p> : null}
        </div>
      </Card>
    </div>
  );
}

function Row({ n, label, good, warn }: { n: number; label: string; good: string; warn?: boolean }) {
  return (
    <li className="flex items-center justify-between gap-3">
      <span className={n ? "text-ink-700" : "text-ink-400"}>{n ? label : good}</span>
      {n ? <span className={cn("rounded-full px-2.5 py-0.5 text-xs font-semibold tabular-nums", warn ? "bg-amber-50 text-amber-800" : "bg-brand-50 text-brand-700")}>{n}</span> : null}
    </li>
  );
}
