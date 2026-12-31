import Link from "next/link";
import { notFound } from "next/navigation";
import { ChevronLeft } from "lucide-react";
import { NoAccess, PageFrame } from "@/components/settings/page-frame";
import { ProgramControls } from "@/components/programs/program-controls";
import { ProgramNotify } from "@/components/programs/program-notify";
import { ProgramGoals } from "@/components/programs/program-goals";
import { ProgramSheet } from "@/components/programs/program-sheet";
import { ProgramInboxes } from "@/components/programs/program-inboxes";
import { ProgramPlaybook } from "@/components/programs/program-playbook";
import { listPlaybooks, loadConfig } from "@/lib/programs/playbook";
import { getProgramSource, suggestCode } from "@/lib/programs/source";
import { ReplanPanel } from "@/components/replan/replan-panel";
import { Card } from "@/components/ui/card";
import { todayIn } from "@/lib/calendar/dates";
import { openSettings } from "@/lib/settings/open";
import { accountCounts, getProgram, getProgramPool } from "@/lib/programs/service";
import { LayoutDashboard } from "lucide-react";
import { effectiveStatus, statusLabel } from "@/lib/programs/status";
import { latestUndoable } from "@/lib/replan/service";

export const dynamic = "force-dynamic";

export default async function ProgramPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { db, item, allowed, canManage, user } = await openSettings("programs");
  if (!db || !allowed) return <NoAccess item={item} db={db} />;
  const program = await getProgram(db, id).catch(() => null);
  if (!program) notFound();
  const [counts, latest, { data: people }, { data: events }] = await Promise.all([
    accountCounts(db),
    latestUndoable(db, { scope: "program", id }),
    db.from("users").select("id, name").eq("active", true).order("name"),
    db.from("activity_log").select("action, actor_id, at, after").eq("entity_type", "program").eq("entity_id", id).order("id", { ascending: false }).limit(8),
  ]);
  const source = await getProgramSource(db, id);
  const pool = await getProgramPool(db, id);
  const pb = await listPlaybooks(db, id);
  const cfgs = new Map(await Promise.all(pb.versions.filter((v) => ["draft", "rejected", "pending", "approved"].includes(v.status)).map(async (v) => [v.id, await loadConfig(db, v.id)] as const)));
  const modeRow = await db.from("programs").select("playbook_mode").eq("id", id).maybeSingle();
  const pbMode = modeRow.data?.playbook_mode === "own" ? "own" : "standard";
  const { data: liveElsewhere } = pb.ready ? await db.from("program_playbooks").select("program_id").eq("status", "approved") : { data: [] as Array<{ program_id: string }> };
  const withLive = new Set((liveElsewhere ?? []).map((r) => r.program_id as string));
  const { data: allProgs } = await db.from("programs").select("id, name").is("deleted_at", null).order("name");
  const { data: mbs } = await db.from("mailboxes").select("id, email, writes_as_user_id, google_token_status, paused_at").order("email");
  const { data: personas } = (mbs ?? []).length ? await db.from("users").select("id, name").in("id", (mbs ?? []).map((m) => m.writes_as_user_id as string)) : { data: [] as Array<{ id: string; name: string }> };
  const personaOf = new Map((personas ?? []).map((u) => [u.id as string, u.name as string]));
  const { data: win } = await db.from("programs").select("starts_on, ends_on").eq("id", id).maybeSingle();
  const robotEmail = (() => { try { return (JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON ?? "{}") as { client_email?: string }).client_email ?? null; } catch { return null; } })();
  const nameOf = new Map((people ?? []).map((u) => [u.id as string, u.name as string]));
  const s = effectiveStatus(program);
  const today = todayIn();
  const manage = canManage || user.role === "manager";

  return (
    <PageFrame item={{ ...item, label: program.name, blurb: program.description || item.blurb }} db={db}
      action={<div className="flex items-center gap-4"><Link href={`/programs/${id}`} className="inline-flex items-center gap-1 text-sm font-medium text-brand-700 hover:underline"><LayoutDashboard size={15} /> Dashboard</Link><Link href="/settings/programs" className="inline-flex items-center gap-1 text-sm font-medium text-brand-700 hover:underline"><ChevronLeft size={15} /> All programs</Link></div>}>
      <Card className="p-5 md:p-6">
        <h2 className="text-[15px] font-semibold">Status</h2>
        <p className="mb-4 mt-0.5 text-sm text-ink-500">{counts.get(id) ?? 0} accounts. Active is normal, Muted keeps Slack quiet, Paused stops the motion.</p>
        <ProgramControls id={id} name={program.name} status={s} label={statusLabel(program)} pauseReason={program.pause_reason} today={today} canManage={manage} />
      </Card>

      <Card className="p-5 md:p-6">
        <h2 className="text-[15px] font-semibold">Dates and targets</h2>
        <p className="mb-4 mt-0.5 text-sm text-ink-500">The dashboard counts from the start date and shows whether you are ahead or behind an even pace to each target.</p>
        <ProgramGoals id={id} canManage={manage} startsOn={(win?.starts_on as string | null) ?? ""} endsOn={(win?.ends_on as string | null) ?? ""} targets={program.targets ?? {}} />
      </Card>

      {program.is_default ? null : (
        <Card className="p-5 md:p-6">
          <h2 className="text-[15px] font-semibold">Program sheet</h2>
          <p className="mb-4 mt-0.5 text-sm text-ink-500">Give this program its own Google Sheet. New accounts from it join this program, and its status is written back to it. The original sheet is not touched.</p>
          <ProgramSheet id={id} canManage={manage} suggestedCode={suggestCode(program.name)} robotEmail={robotEmail} source={source ? { sheetId: source.sheetId, masterTab: source.masterTab, contactsTab: source.contactsTab, idCode: source.idCode, enabled: source.enabled, lastSyncedAt: source.lastSyncedAt, lastStatus: source.lastStatus, lastError: source.lastError } : null} />
        </Card>
      )}

      <Card className="p-5 md:p-6">
        <h2 className="text-[15px] font-semibold">Playbook</h2>
        <p className="mb-4 mt-0.5 text-sm text-ink-500">This program&apos;s own brief for Claude: who you sell to here, the angle, proof and tone. On the Coupa playbook it adds to the three plays. On its own playbook it replaces them. Either way it never overrides the format, fact or sending rules, and a manager other than the author approves it before it is used.</p>
        <ProgramPlaybook id={id} mode={pbMode} configs={Object.fromEntries([...cfgs].map(([k, v]) => [k, v]))} ready={pb.ready} canManage={manage} me={{ id: user.id ?? "", role: user.role }}
          others={(allProgs ?? []).filter((x) => x.id !== id && withLive.has(x.id as string)).map((x) => ({ id: x.id as string, name: x.name as string }))}
          versions={pb.versions.map((v) => ({ id: v.id, versionNo: v.version_no, title: v.title, body: v.body, status: v.status, source: v.source, sourceName: v.source_name, createdBy: v.created_by, submittedBy: v.submitted_by, submittedByName: v.submitted_by ? nameOf.get(v.submitted_by) ?? null : null, decidedByName: v.decided_by ? nameOf.get(v.decided_by) ?? null : null, decidedAt: v.decided_at, decisionNote: v.decision_note, selfApproved: v.self_approved, updatedAt: v.updated_at }))} />
      </Card>

      <Card className="p-5 md:p-6">
        <h2 className="text-[15px] font-semibold">Sending inboxes</h2>
        <p className="mb-4 mt-0.5 text-sm text-ink-500">Keep this program&apos;s mail on its own inboxes so one program&apos;s volume never uses up another&apos;s daily limits. Daily limits and pausing still apply to each inbox.</p>
        <ProgramInboxes id={id} canManage={manage} ready={pool.ready} selected={pool.mailboxIds} allowOwn={pool.allowOwnInbox}
          mailboxes={(mbs ?? []).map((m) => ({ id: m.id as string, email: m.email as string, writesAs: personaOf.get(m.writes_as_user_id as string) ?? null, connected: m.google_token_status === "ok", paused: !!m.paused_at }))} />
      </Card>

      <Card className="p-5 md:p-6">
        <h2 className="text-[15px] font-semibold">Dates</h2>
        <p className="mb-4 mt-0.5 text-sm text-ink-500">Moving a whole program is a big change, so it always shows a preview and asks you to confirm. You can undo it for 24 hours.</p>
        {manage ? <ReplanPanel scope="program" id={id} label={program.name} today={today} canPullEarlier latest={latest} /> : <p className="text-sm text-ink-500">Managers and admins can re-plan a program.</p>}
      </Card>

      <Card className="p-5 md:p-6">
        <h2 className="text-[15px] font-semibold">Slack for this program</h2>
        <p className="mb-4 mt-0.5 text-sm text-ink-500">The overall switches in Settings, then Slack, apply first. These narrow it for this program only.</p>
        <ProgramNotify id={id} canManage={manage} notify={program.notify ?? {}} alwaysPositive={program.always_positive} slackChannelId={program.slack_channel_id ?? ""} ownerId={program.owner_id ?? ""} people={(people ?? []).map((u) => ({ id: u.id as string, name: u.name as string }))} />
      </Card>

      {events?.length ? (
        <Card className="p-5 md:p-6">
          <h2 className="text-[15px] font-semibold">Recent changes</h2>
          <ul className="mt-3 divide-y divide-line text-sm">
            {events.map((e, i) => (
              <li key={i} className="flex flex-wrap justify-between gap-2 py-2">
                <span>{String(e.action).replace(/_/g, " ")} <span className="text-ink-400">by {e.actor_id ? nameOf.get(e.actor_id as string) ?? "someone" : "the system"}</span></span>
                <span className="text-ink-400">{new Date(e.at as string).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}</span>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
    </PageFrame>
  );
}
