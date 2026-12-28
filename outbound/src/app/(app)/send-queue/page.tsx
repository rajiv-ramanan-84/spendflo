import Link from "next/link";
import { requireUser } from "@/lib/auth/session";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { loadSendQueue } from "@/lib/sending/app-send";
import { PageHeader } from "@/components/ui/page-header";
import { SendQueue } from "@/components/send-queue/send-queue";
import { cn } from "@/lib/cn";

export const dynamic = "force-dynamic";

export default async function SendQueuePage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const user = await requireUser();
  const sp = await searchParams;
  const db = supabaseAdmin();
  if (!db || !user.id) return <PageHeader title="Send queue" subtitle="Your account is not linked to the team list yet." />;
  const scope = sp.scope === "team" ? "team" : "mine";
  const data = await loadSendQueue(db, user, scope);

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <PageHeader eyebrow="Today" title="Send queue" subtitle="Everything that is ready to go. Tick what you want out, review, and send." />
        <div className="mb-6 flex items-center gap-3 text-sm">
          {data.canTeam ? (
            <div className="flex gap-1">
              {(["mine", "team"] as const).map((s) => (
                <Link key={s} href={s === "mine" ? "/send-queue" : "/send-queue?scope=team"} className={cn("rounded-full px-3 py-1.5 font-medium", data.scope === s ? "bg-ink-900 text-white" : "text-ink-500 hover:bg-white")}>
                  {s === "mine" ? "My emails" : "Shared inboxes"}
                </Link>
              ))}
            </div>
          ) : null}
          <Link href="/today" className="font-medium text-brand-700 hover:underline">Back to Tasks</Link>
        </div>
      </div>
      {/* Remount when the view changes, so ticks never carry between "mine" and "shared". */}
      <SendQueue key={data.scope} initial={data} />
    </>
  );
}
