"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { BellOff, Pause, Play, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/settings/kit";
import { cn } from "@/lib/cn";

type Props = { id: string; name: string; status: "active" | "muted" | "paused"; label: string; pauseReason: string | null; today: string; canManage: boolean };
type Preview = { ok: boolean; errors: string[]; warnings: string[]; summary: { steps: number; accounts: number; firstDate: string | null; lastDate: string | null; workingDays: number }; needsSecondConfirm: boolean };

const PRESETS = [["1d", "Until tomorrow"], ["3d", "3 days"], ["monday", "Until Monday"], ["forever", "Until I turn it back on"]] as const;
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
const chip: Record<Props["status"], string> = { active: "bg-emerald-50 text-emerald-800", muted: "bg-amber-50 text-amber-800", paused: "bg-rose-50 text-rose-800" };

/** Active, Muted, Paused. Mute is quiet; pause stops the motion; resume re-plans from the day you choose. */
export function ProgramControls({ id, name, status, label, pauseReason, today, canManage }: Props) {
  const router = useRouter();
  const [panel, setPanel] = useState<null | "mute" | "pause" | "resume">(null);
  const [reason, setReason] = useState("");
  const [date, setDate] = useState(today);
  const [keep, setKeep] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [sure, setSure] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function state(body: Record<string, unknown>, done: string) {
    setBusy("state"); setError(null);
    const res = await fetch(`/api/programs/${id}/state`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const d = await res.json().catch(() => ({ ok: false, error: "No response. Try again." }));
    setBusy(null);
    if (!d.ok) return setError(d.error);
    toast(done);
    setPanel(null); setPreview(null); setSure(false); setReason("");
    router.refresh();
  }

  async function check() {
    setBusy("preview"); setError(null); setPreview(null);
    const res = await fetch("/api/replan", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ scope: "program", id, start: { kind: "from", date }, mode: "preview" }) });
    const d = await res.json().catch(() => ({ ok: false, error: "No response. Try again." }));
    setBusy(null);
    if (!d.ok) return setError(d.error);
    setPreview(d.preview as Preview);
  }

  const open = (p: typeof panel) => { setPanel(p); setError(null); setPreview(null); setSure(false); };
  const nothingToMove = preview && !preview.ok;
  const canResume = keep || (!!preview && (preview.ok ? sure || !preview.needsSecondConfirm : true));

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <span className={cn("rounded-full px-3 py-1 text-sm font-medium", chip[status])}>{label}</span>
        {status === "paused" && pauseReason ? <span className="text-sm text-ink-500">Reason: {pauseReason}</span> : null}
        {canManage ? (
          <div className="ml-auto flex flex-wrap gap-2">
            {status === "paused" ? <Button onClick={() => open("resume")}><Play size={15} /> Resume</Button> : null}
            {status === "muted" ? <Button variant="secondary" disabled={!!busy} onClick={() => state({ action: "unmute" }, "Slack is back on for this program.")}><BellOff size={15} /> Unmute</Button> : null}
            {status === "active" ? <Button variant="secondary" onClick={() => open("mute")}><BellOff size={15} /> Mute Slack</Button> : null}
            {status !== "paused" ? <Button variant="secondary" onClick={() => open("pause")}><Pause size={15} /> Pause program</Button> : null}
          </div>
        ) : null}
      </div>

      {panel === "mute" ? (
        <div className="rounded-xl border border-line bg-canvas p-4 text-sm">
          <p className="font-medium">Mute Slack for {name}</p>
          <p className="mt-0.5 text-ink-500">Work carries on. Alerts stay out of Slack and are kept in the app. A positive reply still reaches you and the program owner.</p>
          <div className="mt-3 flex flex-wrap gap-2">
            {PRESETS.map(([k, t]) => <Button key={k} variant="secondary" disabled={!!busy} onClick={() => state({ action: "mute", preset: k }, "Slack is muted for this program.")}>{t}</Button>)}
            <Button variant="secondary" onClick={() => setPanel(null)}>Cancel</Button>
          </div>
        </div>
      ) : null}

      {panel === "pause" ? (
        <div className="rounded-xl border border-rose-200 bg-rose-50/60 p-4 text-sm">
          <p className="font-medium">Pause {name}</p>
          <ul className="mt-1 list-disc pl-5 text-ink-700">
            <li>Nothing sends, nothing is due, and no new campaign launches.</li>
            <li>Emails waiting in the send queue come back out.</li>
            <li>Replies are still detected, and positive ones still reach you.</li>
            <li>Nothing is lost. Resume re-plans the dates from the day you choose.</li>
          </ul>
          <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} placeholder="Why? (optional, shown to the team)" className="mt-3 w-full rounded-xl border border-line bg-white px-3 py-2" />
          <div className="mt-3 flex gap-2">
            <Button disabled={!!busy} onClick={() => state({ action: "pause", reason }, "Program paused.")}>{busy ? "Pausing..." : "Pause program"}</Button>
            <Button variant="secondary" onClick={() => setPanel(null)}>Cancel</Button>
          </div>
        </div>
      ) : null}

      {panel === "resume" ? (
        <div className="rounded-xl border border-line bg-canvas p-4 text-sm">
          <p className="font-medium">Resume {name}</p>
          <p className="mt-0.5 text-ink-500">Open steps are re-planned to start on or after the date you choose, keeping their order and spacing. Sending limits and working days are respected.</p>
          <label className="mt-3 grid gap-1.5"><span className="font-medium">Start from</span><input type="date" min={today} value={date} disabled={keep} onChange={(e) => { setDate(e.target.value); setPreview(null); setSure(false); }} className="w-fit rounded-xl border border-line bg-white px-3 py-2" /></label>
          <label className="mt-3 inline-flex items-center gap-2"><input type="checkbox" className="accent-brand-500" checked={keep} onChange={(e) => { setKeep(e.target.checked); setPreview(null); }} /> Keep the original dates (tasks may show as overdue)</label>

          {preview ? (
            <div className="mt-3 grid gap-2 rounded-lg bg-white p-3">
              {preview.ok ? <p><b>{plural(preview.summary.steps, "step")}</b> across {plural(preview.summary.accounts, "account")} move. First on {preview.summary.firstDate}, last on {preview.summary.lastDate}, over {plural(preview.summary.workingDays, "working day")}.</p> : <p className="text-ink-700">{preview.errors[0]} The program will still resume.</p>}
              {preview.warnings.map((w) => <p key={w} className="flex items-start gap-2 text-amber-800"><TriangleAlert size={15} className="mt-0.5 shrink-0" /> {w}</p>)}
              {preview.ok && preview.needsSecondConfirm ? <label className="inline-flex items-start gap-2"><input type="checkbox" className="mt-0.5 accent-brand-500" checked={sure} onChange={(e) => setSure(e.target.checked)} /> I have read the summary and want to re-plan the whole program.</label> : null}
            </div>
          ) : null}
          {error ? <p role="alert" className="mt-3 rounded-lg bg-rose-50 px-3 py-2 text-rose-800">{error}</p> : null}
          <div className="mt-3 flex flex-wrap gap-2">
            {!keep && !preview ? <Button disabled={!date || !!busy} onClick={check}>{busy === "preview" ? "Checking..." : "Preview"}</Button> : <Button disabled={!canResume || !!busy} onClick={() => state({ action: "resume", startDate: keep ? null : date, keepDates: keep, confirmLarge: sure }, nothingToMove || keep ? "Program resumed." : "Program resumed and re-planned.")}>{busy === "state" ? "Resuming..." : "Resume program"}</Button>}
            <Button variant="secondary" onClick={() => setPanel(null)}>Cancel</Button>
          </div>
        </div>
      ) : null}

      {panel !== "resume" && error ? <p role="alert" className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-800">{error}</p> : null}
    </div>
  );
}
