"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { TriangleAlert } from "lucide-react";
import { SaveBar, toast } from "@/components/settings/kit";

export type PoolMailbox = { id: string; email: string; writesAs: string | null; connected: boolean; paused: boolean };
type Props = { id: string; canManage: boolean; ready: boolean; mailboxes: PoolMailbox[]; selected: string[]; allowOwn: boolean };

/** Which connected mailboxes this program sends from. Nothing ticked means no limit. */
export function ProgramInboxes(p: Props) {
  const router = useRouter();
  const [picked, setPicked] = useState(new Set(p.selected));
  const [own, setOwn] = useState(p.allowOwn);
  const [base, setBase] = useState(() => JSON.stringify({ s: [...p.selected].sort(), o: p.allowOwn }));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const snap = () => JSON.stringify({ s: [...picked].sort(), o: own });

  async function save() {
    setBusy(true); setErr(null);
    const res = await fetch(`/api/programs/${p.id}/inboxes`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ mailboxIds: [...picked], allowOwnInbox: own }) });
    const d = await res.json().catch(() => ({ ok: false, error: "No response. Try again." }));
    setBusy(false);
    if (!d.ok) { setErr(d.error); return; }
    setBase(snap());
    toast(d.restricted ? "Inbox pool saved." : "No limit: every inbox works for this program.");
    router.refresh();
  }

  if (!p.ready) return <p className="text-sm text-amber-800">Run the latest database update (go-live file 11) to turn this on.</p>;
  const limited = picked.size > 0;
  return (
    <div className="grid gap-4">
      <p className={`rounded-xl px-3 py-2 text-sm ${limited ? "bg-brand-50 text-brand-800" : "bg-canvas text-ink-700"}`}>
        {limited ? `This program sends only from the ${picked.size} ticked ${picked.size === 1 ? "inbox" : "inboxes"}${own ? " and people's own Gmail" : ""}.` : "No limit. Every inbox a person can use works for this program."}
      </p>
      {p.mailboxes.length ? (
        <ul className="grid gap-1.5 sm:grid-cols-2">
          {p.mailboxes.map((m) => (
            <li key={m.id}>
              <label className="flex items-start gap-2 rounded-xl border border-line bg-white px-3 py-2 text-sm">
                <input type="checkbox" className="mt-0.5 accent-brand-500" checked={picked.has(m.id)} disabled={!p.canManage}
                  onChange={(e) => setPicked((x) => { const n = new Set(x); if (e.target.checked) n.add(m.id); else n.delete(m.id); return n; })} />
                <span>
                  <span className="font-medium">{m.email}</span>
                  <span className="block text-xs text-ink-500">{m.writesAs ? `Writes as ${m.writesAs}` : "Shared mailbox"}{m.paused ? " · paused" : !m.connected ? " · needs reconnecting" : ""}</span>
                </span>
              </label>
            </li>
          ))}
        </ul>
      ) : <p className="text-sm text-ink-500">No shared mailboxes are connected yet. Add one in Settings, then Mailboxes.</p>}
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" className="accent-brand-500" checked={own} disabled={!p.canManage || !limited} onChange={(e) => setOwn(e.target.checked)} />
        Let people also send from their own Gmail for this program
      </label>
      {err ? <p className="flex items-start gap-2 rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-700"><TriangleAlert size={16} className="mt-0.5 shrink-0" /> {err}</p> : null}
      {p.canManage ? <SaveBar dirty={snap() !== base} busy={busy} error={null} onSave={() => void save()} onDiscard={() => { const b = JSON.parse(base) as { s: string[]; o: boolean }; setPicked(new Set(b.s)); setOwn(b.o); setErr(null); }} /> : null}
    </div>
  );
}
