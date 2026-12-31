import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { requireUser } from "@/lib/auth/session";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { todayIn } from "@/lib/calendar/dates";
import { loadProgramsOverview } from "@/lib/programs/dashboard-load";
import { effectiveStatus, statusLabel } from "@/lib/programs/status";
import { PageHeader } from "@/components/ui/page-header";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/cn";

export const dynamic = "force-dynamic";
const CHIP = { active: "bg-emerald-50 text-emerald-800", muted: "bg-amber-50 text-amber-800", paused: "bg-rose-50 text-rose-800" } as const;

export default async function ProgramsOverviewPage() {
  const user = await requireUser();
  const db = await createSupabaseServerClient();
  const rows = await loadProgramsOverview(db, todayIn(), new Date());
  const manager = user.role === "admin" || user.role === "manager";
  const best = (pick: (r: (typeof rows)[number]) => number) => rows.length > 1 ? Math.max(...rows.map(pick)) : -1;
  const topPen = best((r) => r.penetration);

  return (
    <div>
      <PageHeader title="Programs" subtitle="Every motion side by side, over the last 30 days. Open one for its full dashboard." action={manager ? <Link href="/settings/programs" className="rounded-xl border border-line bg-white px-3 py-2 text-sm font-medium hover:bg-canvas">Manage programs</Link> : undefined} />
      <div className="grid gap-3">
        {rows.map((r) => {
          const st = effectiveStatus(r.program);
          return (
            <Link key={r.program.id} href={`/programs/${r.program.id}`} className="group">
              <Card className="p-4 transition-colors group-hover:border-brand-200 md:px-5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[15px] font-semibold">{r.program.name}</span>
                  {r.program.is_default ? <span className="rounded-full bg-canvas px-2 py-0.5 text-xs text-ink-500">Default</span> : null}
                  <span className={cn("rounded-full px-2.5 py-0.5 text-xs font-medium", CHIP[st])}>{statusLabel(r.program)}</span>
                  <ChevronRight size={18} className="ml-auto text-ink-300 group-hover:text-brand-500" />
                </div>
                <div className="mt-3 grid grid-cols-3 gap-3 text-sm md:grid-cols-7">
                  <Stat label="Accounts" value={String(r.accounts)} />
                  <Stat label="Live campaigns" value={String(r.live)} />
                  <Stat label="Penetration" value={`${r.penetration}%`} brand={r.penetration === topPen && topPen > 0} />
                  <Stat label="Replies" value={String(r.replies)} />
                  <Stat label="Meetings" value={String(r.meetings)} />
                  <Stat label="On time" value={`${r.onTime}%`} />
                  <Stat label="Stalled" value={String(r.stalled)} warn={r.stalled > 0} />
                </div>
              </Card>
            </Link>
          );
        })}
      </div>
    </div>
  );
}

function Stat({ label, value, brand, warn }: { label: string; value: string; brand?: boolean; warn?: boolean }) {
  return (
    <div>
      <div className="text-xs text-ink-400">{label}</div>
      <div className={cn("text-xl font-semibold tabular-nums", brand ? "text-brand-600" : warn ? "text-warning" : "text-ink-900")}>{value}</div>
    </div>
  );
}
