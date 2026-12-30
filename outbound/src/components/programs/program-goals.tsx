"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { SaveBar, toast } from "@/components/settings/kit";

type Props = { id: string; canManage: boolean; startsOn: string; endsOn: string; targets: Record<string, number> };
const input = "w-full rounded-xl border border-line bg-white px-3 py-2 text-sm disabled:bg-canvas";
const FIELDS = [
  ["launched", "Accounts launched", "Accounts with a live campaign at any point"],
  ["penetration", "Penetration %", "Accounts where someone replied or met"],
  ["replies", "Replies", "Real replies, not auto-replies"],
  ["meetings", "Meetings booked", "From campaigns"],
] as const;

/** When the program runs and what it is aiming for. The dashboard shows pace against these. */
export function ProgramGoals(p: Props) {
  const router = useRouter();
  const start = { startsOn: p.startsOn, endsOn: p.endsOn, t: Object.fromEntries(FIELDS.map(([k]) => [k, p.targets[k] ? String(p.targets[k]) : ""])) as Record<string, string> };
  const [v, setV] = useState(start);
  const [base, setBase] = useState(JSON.stringify(start));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function save() {
    setBusy(true); setErr(null);
    const targets = Object.fromEntries(FIELDS.map(([k]) => [k, v.t[k].trim() === "" ? null : Number(v.t[k])]));
    if (Object.values(targets).some((n) => n !== null && (Number.isNaN(n) || (n as number) < 0))) { setBusy(false); return setErr("Targets are whole numbers, zero or more"); }
    const res = await fetch(`/api/programs/${p.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ startsOn: v.startsOn, endsOn: v.endsOn, targets }) });
    const d = await res.json().catch(() => ({ ok: false, error: "No response. Try again." }));
    setBusy(false);
    if (!d.ok) return setErr(d.error);
    setBase(JSON.stringify(v));
    toast("Targets saved.");
    router.refresh();
  }

  return (
    <div className="grid gap-5">
      <div className="grid gap-4 md:grid-cols-2">
        <label className="grid gap-1.5 text-sm"><span className="font-medium">Starts</span><input type="date" className={input} disabled={!p.canManage} value={v.startsOn} onChange={(e) => setV((x) => ({ ...x, startsOn: e.target.value }))} /></label>
        <label className="grid gap-1.5 text-sm"><span className="font-medium">Ends</span><input type="date" className={input} disabled={!p.canManage} value={v.endsOn} onChange={(e) => setV((x) => ({ ...x, endsOn: e.target.value }))} /></label>
      </div>
      <div className="grid gap-4 md:grid-cols-4">
        {FIELDS.map(([k, label, hint]) => (
          <label key={k} className="grid gap-1.5 text-sm">
            <span className="font-medium">{label}</span>
            <input inputMode="numeric" className={input} disabled={!p.canManage} value={v.t[k]} placeholder="No target" onChange={(e) => setV((x) => ({ ...x, t: { ...x.t, [k]: e.target.value.replace(/[^\d.]/g, "") } }))} />
            <span className="text-xs text-ink-400">{hint}</span>
          </label>
        ))}
      </div>
      {p.canManage ? <SaveBar dirty={JSON.stringify(v) !== base} busy={busy} error={err} onSave={save} onDiscard={() => { setV(JSON.parse(base)); setErr(null); }} /> : <p className="text-xs text-ink-400">Managers and admins can change these.</p>}
    </div>
  );
}
