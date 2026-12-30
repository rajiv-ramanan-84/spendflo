"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { SaveBar, toast } from "@/components/settings/kit";

type Props = {
  id: string; canManage: boolean;
  notify: Record<string, boolean>; alwaysPositive: boolean; slackChannelId: string; ownerId: string;
  people: Array<{ id: string; name: string }>;
};

const TYPES = [["reply_alert", "Reply alerts", "Someone replied"], ["account_note", "Account notes", "Meeting booked, tracks paused"]] as const;
const input = "w-full rounded-xl border border-line bg-white px-3 py-2 text-sm disabled:bg-canvas";

/** What Slack says about this program. The overall switches in Settings > Slack apply first. */
export function ProgramNotify(p: Props) {
  const router = useRouter();
  const start = { notify: p.notify, alwaysPositive: p.alwaysPositive, slackChannelId: p.slackChannelId, ownerId: p.ownerId };
  const [v, setV] = useState(start);
  const [base, setBase] = useState(JSON.stringify(start));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function save() {
    setBusy(true); setErr(null);
    const res = await fetch(`/api/programs/${p.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ notify: v.notify, alwaysPositive: v.alwaysPositive, slackChannelId: v.slackChannelId, ownerId: v.ownerId || null }) });
    const d = await res.json().catch(() => ({ ok: false, error: "No response. Try again." }));
    setBusy(false);
    if (!d.ok) return setErr(d.error);
    setBase(JSON.stringify(v));
    toast("Program notifications saved.");
    router.refresh();
  }

  return (
    <div className="grid gap-5">
      <div className="grid gap-2 text-sm">
        <span className="font-medium">Send these to Slack</span>
        {TYPES.map(([k, label, hint]) => (
          <label key={k} className="inline-flex items-center gap-2">
            <input type="checkbox" className="accent-brand-500" disabled={!p.canManage} checked={v.notify[k] !== false} onChange={(e) => setV((x) => ({ ...x, notify: { ...x.notify, [k]: e.target.checked } }))} />
            <span>{label} <span className="text-ink-400">· {hint}</span></span>
          </label>
        ))}
        <label className="mt-1 inline-flex items-start gap-2">
          <input type="checkbox" className="mt-0.5 accent-brand-500" disabled={!p.canManage} checked={v.alwaysPositive} onChange={(e) => setV((x) => ({ ...x, alwaysPositive: e.target.checked }))} />
          <span>Always tell the account owner and the program owner about a positive reply, even when the program is muted or paused <span className="text-ink-400">· a direct message, not the channel</span></span>
        </label>
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <label className="grid gap-1.5 text-sm">
          <span className="font-medium">Program owner</span>
          <select className={input} disabled={!p.canManage} value={v.ownerId} onChange={(e) => setV((x) => ({ ...x, ownerId: e.target.value }))}>
            <option value="">No one</option>
            {p.people.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </select>
          <span className="text-xs text-ink-400">Hears about positive replies when the program is quiet.</span>
        </label>
        <label className="grid gap-1.5 text-sm">
          <span className="font-medium">Own Slack channel (optional)</span>
          <input className={input} disabled={!p.canManage} value={v.slackChannelId} onChange={(e) => setV((x) => ({ ...x, slackChannelId: e.target.value.trim() }))} placeholder="C0123ABCD" />
          <span className="text-xs text-ink-400">Leave empty to use the team channel. Invite the bot first.</span>
        </label>
      </div>
      {p.canManage ? <SaveBar dirty={JSON.stringify(v) !== base} busy={busy} error={err} onSave={save} onDiscard={() => { setV(JSON.parse(base)); setErr(null); }} /> : <p className="text-xs text-ink-400">Managers and admins can change these.</p>}
    </div>
  );
}
