"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, ChevronRight, Clock, Loader2, Send, ShieldAlert, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/cn";
import { etaMinutes, sendable, summarize, tickedByDefault, UNDO_SECONDS, type QueueStatus } from "@/lib/sending/queue-plan";
import type { QueueData, QueueRow, RowStatus } from "@/lib/sending/app-send";

/**
 * Today's send queue: every email that is ready, with a verdict on each. Tick what you want out,
 * review the breakdown by inbox, and send. A 15 second undo covers the whole batch, then the emails
 * go out spaced apart, a few minutes between emails from one inbox. Stop takes back whatever has not gone yet.
 */

const time = (iso: string) => new Intl.DateTimeFormat("en-IN", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" }).format(new Date(iso));

const PILL: Record<RowStatus, { label: (r: QueueRow) => string; cls: string }> = {
  ready: { label: () => "Ready", cls: "bg-emerald-50 text-emerald-700" },
  warn: { label: () => "Past warning level", cls: "bg-amber-50 text-amber-800" },
  later: { label: () => "Inbox full today", cls: "bg-canvas text-ink-700" },
  blocked: { label: () => "Blocked", cls: "bg-rose-50 text-rose-700" },
  queued: { label: (r) => (r.sendAfter ? `Queued, ${time(r.sendAfter)}` : "Queued"), cls: "bg-brand-50 text-brand-700" },
  sending: { label: () => "Sending", cls: "bg-brand-50 text-brand-700" },
};

type Phase =
  | { kind: "idle" }
  | { kind: "confirm" }
  | { kind: "undo"; endsAt: number }
  | { kind: "queuing" };

async function api(url: string, init?: RequestInit) {
  return fetch(url, init).then((r) => r.json()).catch(() => ({ ok: false, error: "Network problem. Nothing was sent." }));
}

export function SendQueue({ initial }: { initial: QueueData }) {
  const [data, setData] = useState(initial);
  const [ticked, setTicked] = useState<Set<string>>(() => new Set(initial.rows.filter((r) => tickedByDefault(r.status as QueueStatus)).map((r) => r.stepId)));
  const [open, setOpen] = useState<string | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [tick, setTick] = useState(() => Date.now());
  const [message, setMessage] = useState<{ tone: "ok" | "warn" | "error"; text: string } | null>(null);
  const [batch, setBatch] = useState<{ total: number } | null>(null);
  const known = useRef(new Set(initial.rows.map((r) => r.stepId)));
  // Read inside refresh, which runs from timers, so it needs the current batch and not a stale copy.
  const batchRef = useRef<{ total: number } | null>(null);

  const rows = data.rows;
  const waiting = rows.filter((r) => r.status === "queued" || r.status === "sending");
  const sum = useMemo(() => summarize(rows, ticked, (r) => r.stepId), [rows, ticked]);
  const overCap = sum.picked > data.settings.bulkMax;
  const eta = etaMinutes(sum.byInbox, data.settings.paceSeconds);

  const refresh = useCallback(async () => {
    const r = await api(`/api/send-queue?scope=${data.scope}`);
    if (!r.ok) return;
    const next: QueueData = r.queue;
    setData(next);
    // The batch is finished when nothing is waiting to go any more.
    if (batchRef.current && !next.rows.some((x) => x.status === "queued" || x.status === "sending")) {
      const failed = next.rows.filter((x) => x.error).length;
      setMessage(failed ? { tone: "warn", text: `Finished. ${failed} did not go out, see the notes below.` } : { tone: "ok", text: `Done. All ${batchRef.current.total} emails were sent.` });
      batchRef.current = null;
      setBatch(null);
    }
    // New ready rows that appear on their own start ticked; a person's own choices are left alone.
    setTicked((t) => {
      const n = new Set([...t].filter((id) => next.rows.some((x) => x.stepId === id && sendable(x.status as QueueStatus))));
      for (const row of next.rows) if (!known.current.has(row.stepId)) { known.current.add(row.stepId); if (tickedByDefault(row.status as QueueStatus)) n.add(row.stepId); }
      return n;
    });
  }, [data.scope]);

  // While anything is waiting to go, watch it go.
  const polling = waiting.length > 0;
  useEffect(() => {
    if (!polling) return;
    const id = setInterval(() => void refresh(), 5000);
    return () => clearInterval(id);
  }, [polling, refresh]);

  // The undo countdown for the whole batch. Leaving the page before it ends queues nothing.
  const start = useCallback(async () => {
    setPhase({ kind: "queuing" });
    const ids = rows.filter((r) => ticked.has(r.stepId) && sendable(r.status as QueueStatus)).map((r) => r.stepId);
    const r = await api("/api/send-queue", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ stepIds: ids }) });
    setPhase({ kind: "idle" });
    if (!r.ok) return setMessage({ tone: "error", text: r.error });
    batchRef.current = { total: r.queued };
    setBatch({ total: r.queued });
    setMessage(r.skipped?.length ? { tone: "warn", text: `${r.queued} queued. ${r.skipped.length} were left out: ${r.skipped.slice(0, 2).map((s: { reason: string }) => s.reason).join("; ")}${r.skipped.length > 2 ? "..." : ""}` } : { tone: "ok", text: `${r.queued} queued. The first one goes out now.` });
    await refresh();
  }, [rows, ticked, refresh]);

  useEffect(() => {
    if (phase.kind !== "undo") return;
    const endsAt = phase.endsAt;
    const id = setInterval(() => {
      const now = Date.now();
      setTick(now);
      if (now >= endsAt) {
        clearInterval(id);
        void start();
      }
    }, 250);
    return () => clearInterval(id);
  }, [phase, start]);

  async function stop() {
    const r = await api("/api/send-queue/cancel", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    batchRef.current = null;
    setBatch(null);
    setMessage(r.ok ? { tone: "warn", text: r.cancelled ? `Stopped. ${r.cancelled} emails were taken back and have not been sent.` : "Nothing left to stop." } : { tone: "error", text: r.error });
    await refresh();
  }

  const toggle = (id: string) => setTicked((t) => { const n = new Set(t); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const readyIds = rows.filter((r) => r.status === "ready").map((r) => r.stepId);
  const allReady = readyIds.length > 0 && readyIds.every((id) => ticked.has(id));
  const secs = phase.kind === "undo" ? Math.max(0, Math.ceil((phase.endsAt - tick) / 1000)) : 0;

  if (!data.settings.appSend) {
    return <Card className="p-6 text-sm text-ink-700">Sending from the app is switched off. An admin can turn it on in Settings, Mailboxes. Until then, use Send in Gmail on each task.</Card>;
  }

  return (
    <div className="space-y-5">
      {message ? (
        <div role="status" className={cn("flex items-start justify-between gap-3 rounded-xl border px-4 py-3 text-sm", message.tone === "ok" ? "border-emerald-200 bg-emerald-50 text-emerald-900" : message.tone === "warn" ? "border-amber-200 bg-amber-50 text-amber-900" : "border-rose-200 bg-rose-50 text-rose-900")}>
          <span>{message.text}</span>
          <button onClick={() => setMessage(null)} className="shrink-0 text-xs font-medium underline-offset-2 hover:underline">Dismiss</button>
        </div>
      ) : null}

      {/* The day at a glance */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Tile label="Ready to send" value={sum.ready} tone="ok" />
        <Tile label="Past warning level" value={sum.warn} tone="warn" hint="You decide" />
        <Tile label="Waiting for tomorrow" value={sum.later} hint="Inbox full today" />
        <Tile label="Blocked" value={sum.blocked} tone={sum.blocked ? "bad" : undefined} hint="Paused or company domain" />
      </div>

      {data.needsEdit ? (
        <p className="text-sm text-ink-500">{data.needsEdit} more {data.needsEdit === 1 ? "email needs" : "emails need"} an edit first, so {data.needsEdit === 1 ? "it is" : "they are"} not here. <Link href="/today?state=edit" className="font-medium text-brand-700 hover:underline">Fix them in Tasks</Link></p>
      ) : null}

      {/* Capacity by inbox */}
      {data.inboxes.length ? (
        <Card className="p-4 md:p-5">
          <h2 className="text-[15px] font-semibold">Inbox capacity today</h2>
          <ul className="mt-3 grid gap-3 md:grid-cols-2">
            {data.inboxes.map((b) => {
              const pct = (n: number) => `${Math.min(100, (n / Math.max(1, b.max)) * 100)}%`;
              const picked = sum.byInbox.find((x) => x.from.toLowerCase() === b.email.toLowerCase())?.n ?? 0;
              return (
                <li key={b.email} className="text-sm">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="min-w-0 truncate font-medium">{b.email}{b.writesAs ? <span className="font-normal text-ink-400"> as {b.writesAs}</span> : null}</span>
                    <span className="shrink-0 text-xs tabular-nums text-ink-500">{b.sent} sent{b.queued ? `, ${b.queued} queued` : ""} of {b.max}{b.paused ? " (paused)" : ""}</span>
                  </div>
                  <div className="mt-1.5 flex h-2 overflow-hidden rounded-full bg-canvas" aria-hidden>
                    <div className="bg-ink-900" style={{ width: pct(b.sent) }} />
                    <div className="bg-brand-500" style={{ width: pct(b.queued) }} />
                    <div className="bg-brand-200" style={{ width: pct(picked) }} />
                  </div>
                </li>
              );
            })}
          </ul>
          <p className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ink-500">
            <span className="inline-flex items-center gap-1.5"><i className="inline-block h-2 w-2 rounded-full bg-ink-900" /> Sent</span>
            <span className="inline-flex items-center gap-1.5"><i className="inline-block h-2 w-2 rounded-full bg-brand-500" /> Queued</span>
            <span className="inline-flex items-center gap-1.5"><i className="inline-block h-2 w-2 rounded-full bg-brand-200" /> Ticked now</span>
          </p>
        </Card>
      ) : null}

      {/* Progress while a batch goes out */}
      {waiting.length ? (
        <Card className="border-brand-200 bg-brand-50/50 p-4 md:p-5">
          <div className="flex flex-wrap items-center gap-3">
            <Loader2 size={16} className="animate-spin text-brand-500" />
            <p className="text-sm text-ink-900"><b>{batch ? `${Math.max(0, batch.total - waiting.length)} of ${batch.total} sent` : `${waiting.length} waiting to go`}</b>
              <span className="text-ink-500"> · about {Math.max(1, etaMinutes(groupCounts(waiting), data.settings.paceSeconds))} min left, one email every ~{Math.round(data.settings.paceSeconds / 60 * 10) / 10 || 1} min per inbox</span></p>
            <Button variant="secondary" className="ml-auto px-3 py-1.5 text-xs" onClick={stop}>Stop and take back the rest</Button>
          </div>
          {batch ? <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-brand-100"><div className="h-full bg-brand-500 transition-all" style={{ width: `${Math.min(100, ((batch.total - waiting.length) / Math.max(1, batch.total)) * 100)}%` }} /></div> : null}
        </Card>
      ) : null}

      {/* The list */}
      <Card className="overflow-hidden">
        {rows.length ? (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[820px] text-left text-sm">
              <thead className="border-b border-line bg-canvas text-xs text-ink-500">
                <tr>
                  <th className="w-10 px-3 py-2.5"><input type="checkbox" aria-label="Tick every ready email" checked={allReady} onChange={() => setTicked((t) => { const n = new Set(t); for (const id of readyIds) { if (allReady) n.delete(id); else n.add(id); } return n; })} /></th>
                  <th className="px-3 py-2.5 font-medium">To</th>
                  <th className="px-3 py-2.5 font-medium">Email</th>
                  <th className="px-3 py-2.5 font-medium">From</th>
                  <th className="px-3 py-2.5 font-medium">Status</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const isOpen = open === r.stepId;
                  const can = sendable(r.status as QueueStatus);
                  const pill = PILL[r.status];
                  return (
                    <RowView key={r.stepId} r={r} isOpen={isOpen} can={can} ticked={ticked.has(r.stepId)} onToggle={() => toggle(r.stepId)} onOpen={() => setOpen(isOpen ? null : r.stepId)} pill={pill} />
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="px-6 py-14 text-center">
            <Check size={22} className="mx-auto text-emerald-600" />
            <p className="mt-2 font-medium">Nothing waiting to send</p>
            <p className="mt-1 text-sm text-ink-500">Emails show up here when they are due and the copy is finished.</p>
          </div>
        )}
      </Card>

      {/* Action bar */}
      {rows.length ? (
        <div className="sticky bottom-3 z-10">
          {phase.kind === "confirm" ? (
            <Card className="border-brand-200 p-4 shadow-lg md:p-5">
              <h3 className="font-semibold">Send {sum.picked} {sum.picked === 1 ? "email" : "emails"}?</h3>
              <ul className="mt-2 divide-y divide-line rounded-xl border border-line text-sm">
                {sum.byInbox.map((b) => (
                  <li key={b.from} className="flex items-center justify-between gap-3 px-3 py-2"><span className="truncate">{b.from}</span><span className="shrink-0 tabular-nums text-ink-700">{b.n} {b.n === 1 ? "email" : "emails"}</span></li>
                ))}
              </ul>
              <p className="mt-2.5 flex items-start gap-1.5 text-sm text-ink-500"><Clock size={15} className="mt-0.5 shrink-0" /> They go out one at a time, about {Math.round(data.settings.paceSeconds / 60 * 10) / 10 || 1} minute apart per inbox, so it takes about {Math.max(1, eta)} minutes. You can stop any time.</p>
              {pickedWarn(rows, ticked) ? <p className="mt-1.5 flex items-start gap-1.5 text-sm text-amber-800"><ShieldAlert size={15} className="mt-0.5 shrink-0" /> {pickedWarn(rows, ticked)} of these are past the warning level for their inbox.</p> : null}
              {pickedFirst(rows, ticked) ? <p className="mt-1.5 text-sm text-ink-500">{pickedFirst(rows, ticked)} are first emails to new people.</p> : null}
              <div className="mt-3 flex flex-wrap gap-2">
                <Button onClick={() => setPhase({ kind: "undo", endsAt: Date.now() + UNDO_SECONDS * 1000 })}><Send size={14} /> Send {sum.picked}</Button>
                <Button variant="secondary" onClick={() => setPhase({ kind: "idle" })}>Not yet</Button>
              </div>
            </Card>
          ) : phase.kind === "undo" || phase.kind === "queuing" ? (
            <Card role="status" aria-live="polite" className="overflow-hidden border-brand-200 shadow-lg">
              <div className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm">
                {phase.kind === "queuing" ? <Loader2 size={15} className="animate-spin text-brand-500" /> : <Send size={15} className="text-brand-500" />}
                <span>{phase.kind === "queuing" ? "Lining them up..." : <>Starting in <b className="tabular-nums">{secs}s</b>. Nothing is queued until the timer ends.</>}</span>
                {phase.kind === "undo" ? <button onClick={() => setPhase({ kind: "idle" })} className="ml-auto inline-flex items-center gap-1 rounded-lg bg-white px-2.5 py-1 text-xs font-medium text-brand-700 ring-1 ring-brand-200 hover:bg-brand-50"><Undo2 size={13} /> Undo</button> : null}
              </div>
              {phase.kind === "undo" ? <div className="h-1 bg-brand-100"><div className="h-full bg-brand-500" style={{ width: `${Math.min(100, ((UNDO_SECONDS * 1000 - (phase.endsAt - tick)) / (UNDO_SECONDS * 1000)) * 100)}%` }} /></div> : null}
            </Card>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-line bg-white px-4 py-3 shadow-lg">
              <p className="text-sm text-ink-700"><b className="tabular-nums">{sum.picked}</b> ticked{overCap ? <span className="ml-2 text-rose-700">One bulk send holds up to {data.settings.bulkMax}. Untick {sum.picked - data.settings.bulkMax}.</span> : null}</p>
              <Button disabled={!sum.picked || overCap} onClick={() => setPhase({ kind: "confirm" })}><Send size={14} /> Review and send {sum.picked || ""}</Button>
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}

function groupCounts(rows: QueueRow[]) {
  const m = new Map<string, number>();
  for (const r of rows) m.set(r.from, (m.get(r.from) ?? 0) + 1);
  return [...m.values()].map((n) => ({ n }));
}

const pickedWarn = (rows: QueueRow[], t: Set<string>) => rows.filter((r) => t.has(r.stepId) && r.status === "warn").length;
const pickedFirst = (rows: QueueRow[], t: Set<string>) => rows.filter((r) => t.has(r.stepId) && sendable(r.status as QueueStatus) && r.firstTouch).length;

function Tile({ label, value, hint, tone }: { label: string; value: number; hint?: string; tone?: "ok" | "warn" | "bad" }) {
  const color = tone === "ok" ? "text-emerald-700" : tone === "warn" ? "text-amber-700" : tone === "bad" ? "text-rose-700" : "text-ink-900";
  return (
    <div className="rounded-[var(--radius-card)] border border-line bg-white px-5 py-4 shadow-[var(--shadow-soft)]">
      <div className="text-xs font-medium text-ink-500">{label}</div>
      <div className={cn("mt-1 text-2xl font-semibold tabular-nums", color)}>{value}</div>
      {hint ? <div className="mt-0.5 text-xs text-ink-400">{hint}</div> : null}
    </div>
  );
}

function RowView({ r, isOpen, can, ticked, onToggle, onOpen, pill }: { r: QueueRow; isOpen: boolean; can: boolean; ticked: boolean; onToggle: () => void; onOpen: () => void; pill: { label: (r: QueueRow) => string; cls: string } }) {
  return (
    <>
      <tr className={cn("border-b border-line last:border-0", isOpen ? "bg-brand-50/40" : "hover:bg-canvas", !can && "text-ink-500")}>
        <td className="px-3 py-3 align-top"><input type="checkbox" aria-label={`Tick the email to ${r.contactName}`} disabled={!can} checked={ticked && can} onChange={onToggle} /></td>
        <td className="px-3 py-3 align-top">
          <div className="font-medium text-ink-900">{r.contactName}</div>
          <div className="text-xs text-ink-500">{r.accountName}{r.tier ? ` · Tier ${r.tier}` : ""}</div>
        </td>
        <td className="max-w-[26rem] px-3 py-3 align-top">
          <button onClick={onOpen} aria-expanded={isOpen} className="flex w-full items-start gap-1.5 text-left">
            {isOpen ? <ChevronDown size={15} className="mt-0.5 shrink-0 text-ink-400" /> : <ChevronRight size={15} className="mt-0.5 shrink-0 text-ink-400" />}
            <span className="min-w-0">
              <span className="block truncate font-medium text-ink-900">{r.subject}</span>
              {!isOpen ? <span className="block truncate text-xs text-ink-500">{r.body.replace(/\s+/g, " ").slice(0, 110)}</span> : null}
            </span>
          </button>
          {r.error ? <p className="mt-1 pl-5 text-xs text-rose-700">Did not go out: {r.error}</p> : r.reason ? <p className="mt-1 pl-5 text-xs text-ink-500">{r.reason}</p> : null}
        </td>
        <td className="px-3 py-3 align-top text-xs"><div className="text-ink-700">{r.from}</div>{r.writesAs ? <div className="text-ink-400">as {r.writesAs}</div> : null}</td>
        <td className="px-3 py-3 align-top">
          <span className={cn("inline-block whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-medium", pill.cls)}>{pill.label(r)}</span>
          {r.firstTouch && can ? <div className="mt-1 text-xs text-ink-400">First email</div> : null}
          {r.overdue ? <div className="mt-1 text-xs text-amber-700">Overdue</div> : null}
        </td>
      </tr>
      {isOpen ? (
        <tr className="border-b border-line bg-brand-50/40">
          <td />
          <td colSpan={4} className="px-3 pb-4">
            <div className="rounded-xl border border-line bg-white p-4 text-sm">
              <div className="text-xs text-ink-500">To {r.to}</div>
              <p className="mt-2 whitespace-pre-wrap text-ink-900">{r.body}</p>
              <div className="mt-3"><Link href={`/accounts/${r.accountId}`} className="text-xs font-medium text-brand-700 hover:underline">Edit this email on the account page</Link></div>
            </div>
          </td>
        </tr>
      ) : null}
    </>
  );
}
