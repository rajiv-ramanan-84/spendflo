"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, Loader2, TriangleAlert } from "lucide-react";
import { toast } from "@/components/settings/kit";

type Counts = { masterRows: number; accountsActive: number; accountsArchived: number; accountsNew: number; accountsNotImported: number; contactRows: number; contactsImported: number; contactsNew: number; contactsNotImported: number };
type Props = {
  id: string; canManage: boolean; suggestedCode: string; robotEmail: string | null;
  source: { sheetId: string; masterTab: string; contactsTab: string; idCode: string; enabled: boolean; lastSyncedAt: string | null; lastStatus: "ok" | "failed" | null; lastError: string | null } | null;
};
const input = "w-full rounded-xl border border-line bg-white px-3 py-2 text-sm disabled:bg-canvas";
const btn = "inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-sm font-medium disabled:opacity-50";

/** Give this program its own Google Sheet: same Master and Contacts layout as the original. */
export function ProgramSheet(p: Props) {
  const router = useRouter();
  const [sheet, setSheet] = useState(p.source ? `https://docs.google.com/spreadsheets/d/${p.source.sheetId}` : "");
  const [masterTab, setMasterTab] = useState(p.source?.masterTab ?? "Master");
  const [contactsTab, setContactsTab] = useState(p.source?.contactsTab ?? "Contacts (Wiza + Evaboot)");
  const [code, setCode] = useState(p.source?.idCode ?? p.suggestedCode);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [report, setReport] = useState<{ dry: boolean; ok: boolean; counts: Counts; fatal: string[]; missing: string[] } | null>(null);
  const live = !!p.source?.enabled;

  async function call(action: string, body: Record<string, unknown> = {}) {
    setBusy(action); setErr(null);
    const res = await fetch(`/api/programs/${p.id}/source`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action, ...body }) });
    const d = await res.json().catch(() => ({ ok: false, error: "No response. Try again." }));
    setBusy(null);
    if (!d.ok) { setErr(d.error); return null; }
    return d;
  }
  async function save() {
    const d = await call("save", { sheet, masterTab, contactsTab, idCode: code });
    if (d) { toast("Sheet connected. Check it before the first sync."); router.refresh(); }
  }
  async function run(action: "check" | "sync") {
    const d = await call(action);
    if (!d) return;
    setReport({ dry: d.dryRun, ok: d.synced, counts: d.counts, fatal: d.fatal ?? [], missing: d.missingWritebackColumns ?? [] });
    if (action === "sync") { toast("Sync finished."); router.refresh(); }
  }

  if (!p.canManage) return <p className="text-sm text-ink-500">{live ? `This program reads its own sheet (code ${p.source!.idCode}).` : "This program has no sheet of its own."}</p>;

  return (
    <div className="grid gap-4">
      <ol className="grid gap-1 text-sm text-ink-700">
        <li>1. Make a copy of your account book (same columns), and fill it with this program&apos;s accounts and people.</li>
        <li>2. Share it with {p.robotEmail ? <span className="font-medium">{p.robotEmail}</span> : "the sync account"} as <span className="font-medium">Editor</span>. The app writes IDs and status back, and only into its own columns.</li>
        <li>3. Paste the link, save, then press Check. Check reads the sheet and changes nothing.</li>
      </ol>
      <label className="grid gap-1.5 text-sm">
        <span className="font-medium">Sheet link</span>
        <input className={input} value={sheet} onChange={(e) => setSheet(e.target.value)} placeholder="https://docs.google.com/spreadsheets/d/..." />
      </label>
      <div className="grid gap-4 md:grid-cols-3">
        <label className="grid gap-1.5 text-sm"><span className="font-medium">Master tab</span><input className={input} value={masterTab} onChange={(e) => setMasterTab(e.target.value)} /></label>
        <label className="grid gap-1.5 text-sm"><span className="font-medium">Contacts tab</span><input className={input} value={contactsTab} onChange={(e) => setContactsTab(e.target.value)} /></label>
        <label className="grid gap-1.5 text-sm">
          <span className="font-medium">ID code</span>
          <input className={input} value={code} disabled={!!p.source} onChange={(e) => setCode(e.target.value.toUpperCase())} maxLength={6} />
          <span className="text-xs text-ink-400">IDs read ACC-{code || "CPG"}-001. Fixed once set.</span>
        </label>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button onClick={save} disabled={!!busy || !sheet.trim()} className={`${btn} bg-brand-600 text-white hover:bg-brand-700`}>{busy === "save" ? <Loader2 size={14} className="animate-spin" /> : null} {p.source ? "Save changes" : "Connect sheet"}</button>
        {live ? (
          <>
            <button onClick={() => void run("check")} disabled={!!busy} className={`${btn} border border-line bg-white hover:bg-canvas`}>{busy === "check" ? <Loader2 size={14} className="animate-spin" /> : null} Check (changes nothing)</button>
            <button onClick={() => void run("sync")} disabled={!!busy} className={`${btn} border border-line bg-white hover:bg-canvas`}>{busy === "sync" ? <Loader2 size={14} className="animate-spin" /> : null} Sync now</button>
            <button onClick={async () => { if (confirm("Stop reading this sheet? People already imported stay.")) { const d = await call("disconnect"); if (d) { toast("Sheet disconnected."); router.refresh(); } } }} disabled={!!busy} className={`${btn} text-rose-700 hover:bg-rose-50`}>Disconnect</button>
          </>
        ) : null}
      </div>

      {p.source ? (
        <p className="text-xs text-ink-500">
          {live ? "Syncs with the original sheet every hour." : "Disconnected."}{" "}
          {p.source.lastSyncedAt ? `Last sync ${new Date(p.source.lastSyncedAt).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}: ${p.source.lastStatus === "ok" ? "ok" : "failed"}.` : "Not synced yet."}
          {p.source.lastStatus === "failed" && p.source.lastError ? <span className="text-rose-700"> {p.source.lastError}</span> : null}
        </p>
      ) : null}

      {err ? <p className="flex items-start gap-2 rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-700"><TriangleAlert size={16} className="mt-0.5 shrink-0" /> {err}</p> : null}
      {report ? (
        <div className={`rounded-xl border px-4 py-3 text-sm ${report.ok ? "border-emerald-200 bg-emerald-50" : "border-amber-200 bg-amber-50"}`}>
          <p className="flex items-center gap-2 font-medium">{report.ok ? <CheckCircle2 size={16} className="text-emerald-600" /> : <TriangleAlert size={16} className="text-amber-600" />} {report.dry ? "Check" : "Sync"} {report.ok ? "looks good" : "found a problem"}</p>
          {report.fatal.length ? <ul className="mt-1 list-disc pl-5">{report.fatal.map((f) => <li key={f}>{f}</li>)}</ul> : (
            <p className="mt-1 text-ink-700">{report.counts.masterRows} account rows ({report.counts.accountsActive} active, {report.counts.accountsArchived} archived, {report.counts.accountsNew} new, {report.counts.accountsNotImported} held back). {report.counts.contactRows} people rows ({report.counts.contactsImported} usable, {report.counts.contactsNew} new, {report.counts.contactsNotImported} held back).</p>
          )}
          {report.missing.length ? <p className="mt-1 text-amber-800">Add these columns to Master so status can be written back: {report.missing.join(", ")}.</p> : null}
        </div>
      ) : null}
    </div>
  );
}
