import Link from "next/link";
import { requireUser } from "@/lib/auth/session";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { loadHome } from "@/lib/home/load";
import { PageHeader } from "@/components/ui/page-header";
import { Health, LaunchReady, NeedsYou, Pulse, SendToday, Workload } from "@/components/home/blocks";
import { cn } from "@/lib/cn";

export const dynamic = "force-dynamic";

function greeting() {
  const hour = Number(new Intl.DateTimeFormat("en-IN", { hour: "numeric", hour12: false, timeZone: "Asia/Kolkata" }).format(new Date()));
  return hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
}

export default async function HomePage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const user = await requireUser();
  const sp = await searchParams;
  const scope = sp.scope === "team" ? "team" : "mine";
  const admin = supabaseAdmin();
  if (!admin || !user.id) return <PageHeader title="Home" subtitle="Your account is not linked to the team list yet." />;
  const userDb = await createSupabaseServerClient();
  const m = await loadHome(userDb, admin, user, scope);
  const dateLabel = new Intl.DateTimeFormat("en-IN", { weekday: "long", day: "numeric", month: "long", timeZone: "Asia/Kolkata" }).format(new Date());

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <PageHeader
          eyebrow={dateLabel}
          title={`${greeting()}, ${user.name.split(" ")[0]}`}
          subtitle={m.allClear ? "All clear. Nothing needs you right now." : m.needsTotal ? `${m.needsTotal} ${m.needsTotal === 1 ? "thing needs" : "things need"} you. The most urgent are first.` : "Here is where things stand."}
        />
        <div className="mb-6 flex gap-1 text-sm">
          {(["mine", "team"] as const).map((s) => (
            <Link key={s} href={s === "mine" ? "/home" : "/home?scope=team"} className={cn("rounded-full px-3 py-1.5 font-medium", scope === s ? "bg-ink-900 text-white" : "text-ink-500 hover:bg-white")}>
              {s === "mine" ? "Me" : "Whole team"}
            </Link>
          ))}
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="lg:col-span-2"><NeedsYou m={m} /></div>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-1">
          <SendToday m={m} />
          <LaunchReady m={m} />
        </div>
        <div className="lg:col-span-2"><Workload m={m} /></div>
        <div className="grid gap-4">
          <Pulse m={m} />
        </div>
        <div className="lg:col-span-3"><Health m={m} /></div>
      </div>
    </>
  );
}
