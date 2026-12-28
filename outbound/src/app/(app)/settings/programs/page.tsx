import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { NoAccess, PageFrame } from "@/components/settings/page-frame";
import { NewProgram } from "@/components/programs/new-program";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/cn";
import { openSettings } from "@/lib/settings/open";
import { accountCounts, listPrograms } from "@/lib/programs/service";
import { effectiveStatus, statusLabel } from "@/lib/programs/status";

export const dynamic = "force-dynamic";

const CHIP = { active: "bg-emerald-50 text-emerald-800", muted: "bg-amber-50 text-amber-800", paused: "bg-rose-50 text-rose-800" } as const;

export default async function ProgramsPage() {
  const { db, item, allowed, canManage } = await openSettings("programs");
  if (!db || !allowed) return <NoAccess item={item} db={db} />;
  const [programs, counts, { data: people }] = await Promise.all([listPrograms(db), accountCounts(db), db.from("users").select("id, name")]);
  const nameOf = new Map((people ?? []).map((u) => [u.id as string, u.name as string]));
  return (
    <PageFrame item={item} db={db} changed={{ entityType: "program" }} action={canManage ? <NewProgram /> : undefined}>
      <div className="grid gap-3">
        {programs.map((p) => {
          const s = effectiveStatus(p);
          return (
            <Link key={p.id} href={`/settings/programs/${p.id}`} className="group">
              <Card className="flex flex-wrap items-center gap-x-4 gap-y-2 p-4 transition-colors group-hover:border-brand-200 md:px-5">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold">{p.name}</span>
                    {p.is_default ? <span className="rounded-full bg-canvas px-2 py-0.5 text-xs text-ink-500">Default</span> : null}
                    <span className={cn("rounded-full px-2.5 py-0.5 text-xs font-medium", CHIP[s])}>{statusLabel(p)}</span>
                  </div>
                  <p className="mt-0.5 truncate text-sm text-ink-500">{p.description || "No description yet."}</p>
                </div>
                <div className="text-right text-sm text-ink-500"><div><b className="font-semibold text-ink-900 tabular-nums">{counts.get(p.id) ?? 0}</b> accounts</div><div>{p.owner_id ? `Owner: ${nameOf.get(p.owner_id) ?? "unknown"}` : "No owner"}</div></div>
                <ChevronRight size={18} className="text-ink-300 group-hover:text-brand-500" />
              </Card>
            </Link>
          );
        })}
      </div>
    </PageFrame>
  );
}
