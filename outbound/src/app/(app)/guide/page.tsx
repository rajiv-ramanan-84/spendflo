import Link from "next/link";
import { ArrowRight, Printer } from "lucide-react";
import { requireUser } from "@/lib/auth/session";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { Card } from "@/components/ui/card";
import { TeamPanel } from "@/components/guide/team-panel";
import { appUrl } from "@/lib/slack/posts";
import { loadTeamReadiness } from "@/lib/guide/team";
import { ADD_PERSON_SQL, ASSISTANT, DAY_FLOW, FIRST_WEEK, GLOSSARY, ROLE_LABEL, ROLE_LINE, RULES, WHO_TO_ASK, welcomeMessage, type GuideRole, type Section } from "@/lib/guide/content";
import { PrintButton } from "@/components/guide/print-button";

export const dynamic = "force-dynamic";
export const metadata = { title: "Guide" };

const ROLES: GuideRole[] = ["member", "manager", "admin"];
const FLOW = ["Signals find the account", "A plan is drafted", "You review and send", "Replies come back sorted", "The plan adjusts"];

function Bullets({ s }: { s: Section }) {
  return (
    <Card className="p-5 md:p-6 print:break-inside-avoid">
      <h2 className="text-[15px] font-semibold">{s.title}</h2>
      <p className="mb-3 mt-0.5 text-sm text-ink-500">{s.lead}</p>
      <ul className="grid gap-2 text-sm text-ink-700">{s.bullets?.map((b) => <li key={b} className="flex gap-2"><span className="mt-2 size-1.5 shrink-0 rounded-full bg-brand-400" />{b}</li>)}</ul>
    </Card>
  );
}

export default async function GuidePage({ searchParams }: { searchParams: Promise<{ role?: string }> }) {
  const user = await requireUser();
  const { role: wanted } = await searchParams;
  const mine = (user.role as GuideRole) ?? "member";
  const role: GuideRole = ROLES.includes(wanted as GuideRole) ? (wanted as GuideRole) : mine;
  const canOnboard = mine === "manager" || mine === "admin";
  const db = supabaseAdmin();
  const team = canOnboard && db ? await loadTeamReadiness(db).catch(() => []) : [];
  const url = appUrl();
  const steps = FIRST_WEEK[role];

  return (
    <div className="grid gap-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Guide</h1>
          <p className="mt-1 max-w-2xl text-sm text-ink-500">How the Outbound Command Center works, and what to do in the first week. Written so someone new can follow it without you in the room.</p>
        </div>
        <PrintButton icon={<Printer size={15} />} />
      </div>

      <Card className="p-5 md:p-6 print:break-inside-avoid">
        <h2 className="text-[15px] font-semibold">The idea in one line</h2>
        <p className="mt-1 max-w-3xl text-sm text-ink-700">The app finds accounts with a reason to talk, drafts the plan, and tells you what to do each day. You stay in charge of every email that goes out.</p>
        <ol className="mt-4 grid gap-2 sm:grid-cols-5">
          {FLOW.map((f, i) => (
            <li key={f} className="relative rounded-xl border border-line bg-canvas px-3 py-3 text-sm">
              <span className="mb-1 block text-xs font-semibold text-brand-700">{i + 1}</span>{f}
            </li>
          ))}
        </ol>
      </Card>

      {canOnboard ? (
        <Card className="p-5 md:p-6 print:hidden">
          <h2 className="text-[15px] font-semibold">Get someone started</h2>
          <p className="mb-3 mt-0.5 text-sm text-ink-500">Everyone on the team, and whether they are set up to work. Copy the welcome message, send it, and come back here to see the checks turn green.</p>
          <details className="mb-4 rounded-xl border border-line bg-canvas px-4 py-3 text-sm">
            <summary className="cursor-pointer font-medium">Adding someone new? They have to be on the team list first</summary>
            <p className="mt-2 text-ink-500">Nobody can sign in until they are on the team list with a Spendflo address. An admin adds them in Supabase, SQL Editor. They appear here after their first sign in.</p>
            <pre className="mt-2 overflow-auto rounded-lg bg-white p-3 text-xs text-ink-700">{ADD_PERSON_SQL}</pre>
          </details>
          {team.length ? <TeamPanel people={team.map((m) => ({ id: m.id, name: m.name, email: m.email, roleLabel: ROLE_LABEL[m.role], ready: m.readiness.ready, done: m.readiness.done, items: m.readiness.items, welcome: welcomeMessage({ name: m.name, role: m.role, appUrl: url, from: user.name }) }))} /> : <p className="text-sm text-ink-500">No one else is on the team yet.</p>}
        </Card>
      ) : null}

      <Card className="p-5 md:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-[15px] font-semibold">Your first week</h2>
            <p className="mt-0.5 text-sm text-ink-500">{ROLE_LINE[role]}</p>
          </div>
          <div className="inline-flex rounded-xl border border-line bg-canvas p-1 text-sm print:hidden" role="tablist" aria-label="Show the guide for a role">
            {ROLES.map((r) => (
              <Link key={r} href={`/guide?role=${r}`} role="tab" aria-selected={r === role} className={`rounded-lg px-3 py-1.5 font-medium ${r === role ? "bg-white text-brand-700 shadow-sm" : "text-ink-500 hover:text-ink-900"}`}>{ROLE_LABEL[r]}</Link>
            ))}
          </div>
        </div>
        <ol className="mt-4 grid gap-2.5">
          {steps.map((s, i) => (
            <li key={s.text} className="flex items-start gap-3 text-sm">
              <span className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full bg-brand-50 text-xs font-semibold text-brand-700">{i + 1}</span>
              <span className="flex-1 text-ink-700">{s.text}</span>
              {s.href ? <Link href={s.href} className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-sm font-medium text-brand-700 hover:underline print:hidden">{s.cta} <ArrowRight size={14} /></Link> : null}
            </li>
          ))}
        </ol>
      </Card>

      <Card className="p-5 md:p-6 print:break-inside-avoid">
        <h2 className="text-[15px] font-semibold">{DAY_FLOW.title}</h2>
        <p className="mb-3 mt-0.5 text-sm text-ink-500">{DAY_FLOW.lead}</p>
        <ol className="grid gap-2.5">
          {DAY_FLOW.steps?.map((s, i) => (
            <li key={s.text} className="flex items-start gap-3 text-sm">
              <span className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full bg-canvas text-xs font-semibold text-ink-700">{i + 1}</span>
              <span className="flex-1 text-ink-700">{s.text}</span>
              {s.href ? <Link href={s.href} className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-sm font-medium text-brand-700 hover:underline print:hidden">{s.cta} <ArrowRight size={14} /></Link> : null}
            </li>
          ))}
        </ol>
      </Card>

      <Bullets s={RULES} />
      <Bullets s={ASSISTANT} />

      <Card className="p-5 md:p-6">
        <h2 className="text-[15px] font-semibold">Words you will hear</h2>
        <dl className="mt-3 grid gap-x-8 gap-y-3 text-sm md:grid-cols-2">
          {GLOSSARY.map(([t, m]) => <div key={t}><dt className="font-medium">{t}</dt><dd className="text-ink-500">{m}</dd></div>)}
        </dl>
      </Card>

      <Bullets s={WHO_TO_ASK} />
    </div>
  );
}
