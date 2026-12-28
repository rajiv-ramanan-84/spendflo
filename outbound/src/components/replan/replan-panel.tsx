"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { CalendarClock, Check, TriangleAlert, Undo2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";

type Scope = "account" | "person" | "program";
type Preview = {
  ok: boolean; text: string; label: string; startDate: string; errors: string[]; warnings: string[];
  summary: { steps: number; accounts: number; people: number; firstDate: string | null; lastDate: string | null; workingDays: number; heldByLimits: number; pullFromQueue: number; unchanged: number };
  left: { replied: number; dnc: number; pausedTrack: number; waitingOnTrigger: number; beingSent: number; alreadyLater: number };
  staleCount: number; needsSecondConfirm: boolean;
};
type Applied = { runId: string; undoUntil: string; steps: number; warnings: string[] };
export type LatestRun = { id: string; step_count: number; start_date: string; expires_at: string; request_text: string | null } | null;

const fmt = (d: string) => new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short" }).format(new Date(`${d}T12:00:00Z`));
const plural = (n: number, w: string, p = `${w}s`) => `${n} ${n === 1 ? w : p}`;

/**
 * Re-plan the dates: always a preview first, then Approve. A big change asks twice. Undo stays for 24 hours.
 * Used on an account, a person and a program, and it is the same engine the chat assistant uses.
 */
export function ReplanPanel({ scope, id, label, today, canPullEarlier, latest, compact }: { scope: Scope; id: string; label: string; today: string; canPullEarlier: boolean; latest: LatestRun; compact?: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<"after" | "from">("after");
  const [date, setDate] = useState("");
  const [earlier, setEarlier] = useState(false);
  const [sure, setSure] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [applied, setApplied] = useState<Applied | null>(null);
  const [busy, setBusy] = useState<"preview" | "apply" | "undo" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [undone, setUndone] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => { if (open) box.current?.focus(); }, [open]);
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => { if (e.key === "Escape" && !busy) close(); };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  });

  function close() {
    const changed = !!applied;
    setOpen(false); setPreview(null); setApplied(null); setError(null); setSure(false);
    if (changed) router.refresh();
  }
  const reset = () => { setPreview(null); setSure(false); setError(null); };

  async function post(mode: "preview" | "apply") {
    setBusy(mode); setError(null);
    const res = await fetch("/api/replan", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ scope, id, start: { kind, date }, mode, allowEarlier: earlier, confirmLarge: sure, requestText: `Re-plan ${label} ${kind === "after" ? "after" : "from"} ${date}` }) });
    const d = await res.json().catch(() => ({ ok: false, error: "No response. Try again." }));
    setBusy(null);
    if (!d.ok) return setError(d.error);
    if (mode === "preview") setPreview(d.preview as Preview); else setApplied(d.applied as Applied);
  }

  async function undo(runId: string) {
    setBusy("undo"); setError(null);
    const res = await fetch("/api/replan/undo", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ runId }) });
    const d = await res.json().catch(() => ({ ok: false, error: "No response. Try again." }));
    setBusy(null);
    if (!d.ok) return setError(d.error);
    const skipped = Number(d.skipped) || 0;
    setUndone(`Put back ${plural(d.restored, "step")}${skipped ? `. ${plural(skipped, "step")} left as they are because they were done or moved again.` : "."}`);
    setApplied(null);
    router.refresh();
  }

  const left = preview ? [
    preview.left.replied && `${preview.left.replied} from people who replied`,
    preview.left.dnc && `${preview.left.dnc} on do-not-contact`,
    preview.left.pausedTrack && `${preview.left.pausedTrack} on paused tracks`,
    preview.left.waitingOnTrigger && `${preview.left.waitingOnTrigger} waiting on a trigger`,
    preview.left.beingSent && `${preview.left.beingSent} being sent now`,
    preview.left.alreadyLater && `${preview.left.alreadyLater} already later than that date`,
  ].filter(Boolean) as string[] : [];

  const canApprove = !!preview?.ok && !busy && (!preview.needsSecondConfirm || sure);

  return (
    <>
      <div className={cn("flex flex-wrap items-center gap-2", compact ? "" : "")}>
        <Button variant="secondary" className="px-3 py-1.5" onClick={() => { setUndone(null); setOpen(true); }}><CalendarClock size={15} /> Re-plan dates</Button>
        {latest && !undone ? (
          <button onClick={() => undo(latest.id)} disabled={!!busy} className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs font-medium text-ink-500 hover:bg-canvas hover:text-ink-900 disabled:opacity-50" title={`Undo is open until ${new Date(latest.expires_at).toLocaleString()}`}>
            <Undo2 size={13} /> Undo last re-plan ({plural(latest.step_count, "step")}, from {fmt(latest.start_date)})
          </button>
        ) : null}
        {undone ? <span className="text-xs text-emerald-700">{undone}</span> : null}
        {!open && error ? <span className="text-xs text-rose-700">{error}</span> : null}
      </div>

      {open ? (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-ink-900/40 p-4 sm:items-center" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) close(); }}>
          <div ref={box} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="replan-title" className="flex max-h-[90dvh] w-full max-w-lg flex-col rounded-2xl bg-white shadow-xl outline-none">
            <div className="flex items-start justify-between gap-3 px-5 pt-5">
              <div>
                <h2 id="replan-title" className="text-lg font-semibold">{applied ? "Re-planned" : `Re-plan ${label}`}</h2>
                {!applied ? <p className="mt-0.5 text-sm text-ink-500">Moves the open steps. Order, spacing and wording stay. Nothing changes until you approve.</p> : null}
              </div>
              <button aria-label="Close" onClick={close} disabled={!!busy} className="rounded-lg p-1 text-ink-400 hover:bg-canvas hover:text-ink-900"><X size={18} /></button>
            </div>

            <div className="overflow-y-auto px-5 py-4 text-sm">
              {applied ? (
                <div className="grid gap-3">
                  <p className="flex items-start gap-2"><Check size={18} className="mt-0.5 shrink-0 text-emerald-600" /> <span><b>{plural(applied.steps, "step")}</b> moved. You can undo this until {new Date(applied.undoUntil).toLocaleString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" })}.</span></p>
                  {applied.warnings.map((w) => <p key={w} className="flex items-start gap-2 text-amber-800"><TriangleAlert size={16} className="mt-0.5 shrink-0" /> {w}</p>)}
                </div>
              ) : (
                <div className="grid gap-4">
                  <div className="grid gap-2">
                    <div className="inline-flex w-fit rounded-xl border border-line p-0.5 text-sm" role="radiogroup" aria-label="How to read the date">
                      {([["after", "Start after"], ["from", "Start on"]] as const).map(([k, t]) => (
                        <button key={k} role="radio" aria-checked={kind === k} onClick={() => { setKind(k); reset(); }} className={cn("rounded-lg px-3 py-1.5 font-medium", kind === k ? "bg-ink-900 text-white" : "text-ink-500 hover:text-ink-900")}>{t}</button>
                      ))}
                    </div>
                    <input type="date" min={today} value={date} onChange={(e) => { setDate(e.target.value); reset(); }} className="w-full rounded-xl border border-line px-3 py-2 text-sm" aria-label="Date" />
                    <p className="text-xs text-ink-400">{kind === "after" ? "The first step lands on the next working day after this date." : "The first step lands on this day, or the next working day."}</p>
                  </div>
                  {canPullEarlier ? <label className="inline-flex items-center gap-2 text-sm"><input type="checkbox" className="accent-brand-500" checked={earlier} onChange={(e) => { setEarlier(e.target.checked); reset(); }} /> Also pull campaigns earlier if they start later than this date</label> : null}

                  {error ? <p role="alert" className="rounded-lg bg-rose-50 px-3 py-2 text-rose-800">{error}</p> : null}

                  {preview ? (
                    <div className={cn("grid gap-3 rounded-xl border p-3.5", preview.ok ? "border-line bg-canvas" : "border-rose-200 bg-rose-50")}>
                      {preview.ok ? (
                        <>
                          <p className="font-medium">{plural(preview.summary.steps, "step")} across {plural(preview.summary.accounts, "account")} and {plural(preview.summary.people, "person", "people")}</p>
                          <p className="text-ink-700">First step on <b>{preview.summary.firstDate && fmt(preview.summary.firstDate)}</b>, last on <b>{preview.summary.lastDate && fmt(preview.summary.lastDate)}</b>, over {plural(preview.summary.workingDays, "working day")}.{preview.summary.heldByLimits ? ` ${plural(preview.summary.heldByLimits, "step")} spread out by sending limits.` : ""}</p>
                          {left.length ? <p className="text-ink-500"><b className="font-medium text-ink-700">Left alone:</b> {left.join(", ")}.</p> : null}
                        </>
                      ) : <p className="text-rose-800">{preview.errors[0]}</p>}
                      {preview.warnings.map((w) => <p key={w} className="flex items-start gap-2 text-amber-800"><TriangleAlert size={15} className="mt-0.5 shrink-0" /> {w}</p>)}
                      {preview.ok && preview.needsSecondConfirm ? (
                        <label className="flex items-start gap-2 rounded-lg bg-white px-3 py-2 text-ink-900"><input type="checkbox" className="mt-0.5 accent-brand-500" checked={sure} onChange={(e) => setSure(e.target.checked)} /> <span>This is a big change: <b>{plural(preview.summary.steps, "step")}</b>{scope === "program" ? " across a whole program" : ""}. I have read the summary and want to go ahead.</span></label>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line px-5 py-3">
              {applied ? (
                <>
                  <Button variant="secondary" disabled={!!busy} onClick={() => undo(applied.runId)}><Undo2 size={15} /> {busy === "undo" ? "Undoing..." : "Undo"}</Button>
                  <Button onClick={close}>Done</Button>
                </>
              ) : (
                <>
                  <Button variant="secondary" onClick={close} disabled={!!busy}>Cancel</Button>
                  {!preview ? <Button disabled={!date || !!busy} onClick={() => post("preview")}>{busy === "preview" ? "Checking..." : "Preview"}</Button> : <Button disabled={!canApprove} onClick={() => post("apply")}>{busy === "apply" ? "Applying..." : "Approve and re-plan"}</Button>}
                </>
              )}
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
