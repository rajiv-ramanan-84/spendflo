import Link from "next/link";
import { notFound } from "next/navigation";
import { ChevronLeft } from "lucide-react";
import { NoAccess, PageFrame } from "@/components/settings/page-frame";
import { ProgramControls } from "@/components/programs/program-controls";
import { ProgramNotify } from "@/components/programs/program-notify";
import { ReplanPanel } from "@/components/replan/replan-panel";
import { Card } from "@/components/ui/card";
import { todayIn } from "@/lib/calendar/dates";
import { openSettings } from "@/lib/settings/open";
import { accountCounts, getProgram } from "@/lib/programs/service";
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
  const nameOf = new Map((people ?? []).map((u) => [u.id as string, u.name as string]));
  const s = effectiveStatus(program);
  const today = todayIn();
  const manage = canManage || user.role === "manager";

  return (
    <PageFrame item={{ ...item, label: program.name, blurb: program.description || item.blurb }} db={db}
      action={<Link href="/settings/programs" className="inline-flex items-center gap-1 text-sm font-medium text-brand-700 hover:underline"><ChevronLeft size={15} /> All programs</Link>}>
      <Card className="p-5 md:p-6">
        <h2 className="text-[15px] font-semibold">Status</h2>
        <p className="mb-4 mt-0.5 text-sm text-ink-500">{counts.get(id) ?? 0} accounts. Active is normal, Muted keeps Slack quiet, Paused stops the motion.</p>
        <ProgramControls id={id} name={program.name} status={s} label={statusLabel(program)} pauseReason={program.pause_reason} today={today} canManage={manage} />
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
