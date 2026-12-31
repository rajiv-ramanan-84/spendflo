"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, Copy, FileUp, Loader2, TriangleAlert } from "lucide-react";
import { toast } from "@/components/settings/kit";
import { extractText, ACCEPT } from "@/lib/agent/extract";
import { ProgramConfigEditor } from "./program-config";
import type { ProgramConfig } from "@/lib/playbook/config-model";
import { PLAYBOOK_MAX, STATUS_LABEL, canDo, type PlaybookStatus } from "@/lib/programs/playbook-rules";

export type PbVersion = {
  id: string; versionNo: number; title: string; body: string; status: PlaybookStatus; source: string; sourceName: string | null;
  createdBy: string | null; submittedBy: string | null; submittedByName: string | null; decidedByName: string | null; decidedAt: string | null; decisionNote: string | null; selfApproved: boolean; updatedAt: string;
};
type Props = { id: string; mode: "standard" | "own"; configs: Record<string, { supported: boolean; config: ProgramConfig | null }>; ready: boolean; canManage: boolean; me: { id: string; role: string }; versions: PbVersion[]; others: Array<{ id: string; name: string }> };

const input = "w-full rounded-xl border border-line bg-white px-3 py-2 text-sm";
const btn = "inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-sm font-medium disabled:opacity-50";
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "");
const TONE: Record<PlaybookStatus, string> = { draft: "bg-canvas text-ink-700", pending: "bg-amber-50 text-amber-800", approved: "bg-emerald-50 text-emerald-800", rejected: "bg-rose-50 text-rose-700", retired: "bg-canvas text-ink-400" };

/** A program's own brief for Claude: write it, upload a file, or copy another program's. A different manager approves it. */
export function ProgramPlaybook(p: Props) {
  const router = useRouter();
  const live = p.versions.find((v) => v.status === "approved") ?? null;
  const open = p.versions.filter((v) => v.status === "draft" || v.status === "pending" || v.status === "rejected");
  const [editing, setEditing] = useState<string | "new" | null>(null);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [source, setSource] = useState<{ kind: "written" | "uploaded"; name: string | null }>({ kind: "written", name: null });
  const [clone, setClone] = useState(p.others[0]?.id ?? "");
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const [showLive, setShowLive] = useState(false);
  const file = useRef<HTMLInputElement>(null);

  async function call(key: string, payload: Record<string, unknown>) {
    setBusy(key); setErr(null);
    const res = await fetch(`/api/programs/${p.id}/playbook`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
    const d = await res.json().catch(() => ({ ok: false, error: "No response. Try again." }));
    setBusy(null);
    if (!d.ok) { setErr(d.error); return null; }
    setNotes(d.warnings ?? []);
    router.refresh();
    return d;
  }
  const startNew = (t = "", b = "", s: { kind: "written" | "uploaded"; name: string | null } = { kind: "written", name: null }) => { setEditing("new"); setTitle(t); setBody(b); setSource(s); setErr(null); setNotes([]); };
  const startEdit = (v: PbVersion) => { setEditing(v.id); setTitle(v.title); setBody(v.body); setErr(null); setNotes([]); };

  async function save() {
    const d = editing === "new"
      ? await call("save", { action: "create", title, body, source: source.kind, sourceName: source.name })
      : await call("save", { action: "update", versionId: editing, title, body });
    if (d) { toast("Saved as a draft."); setEditing(null); }
  }
  async function pick(f: File | undefined) {
    if (!f) return;
    setBusy("read"); setErr(null);
    try {
      const { text } = await extractText(f);
      if (!text.trim()) throw new Error("No text could be read from that file. If it is a scan, paste the text instead.");
      startNew(f.name.replace(/\.[^.]+$/, "").slice(0, 120), text.slice(0, PLAYBOOK_MAX + 1), { kind: "uploaded", name: f.name });
    } catch (e) { setErr((e as Error).message); }
    setBusy(null);
    if (file.current) file.current.value = "";
  }
  async function act(v: PbVersion, action: "submit" | "withdraw" | "approve" | "reject") {
    let note: string | null = null;
    if (action === "reject") { note = prompt("What should change? The author will see this."); if (!note?.trim()) return; }
    if (action === "approve" && !confirm(`Make version ${v.versionNo} live? It will guide every new draft for this program${live ? " and replace the current one" : ""}.`)) return;
    const d = await call(`${action}-${v.id}`, { action, versionId: v.id, note });
    if (d) toast({ submit: "Sent for approval.", withdraw: "Pulled back to draft.", approve: d.selfApproved ? "Live. You approved your own version, and that is logged." : "Live.", reject: "Sent back with your note." }[action]);
  }

  async function setMode(mode: "standard" | "own") {
    const msg = mode === "own"
      ? "Draft this program from its own playbook only? The Coupa plays stop applying to its accounts, and it cannot draft until a playbook is approved."
      : "Go back to the Coupa playbook? The program's own playbook stays saved but stops guiding drafts.";
    if (!confirm(msg)) return;
    const d = await call("mode", { action: "mode", mode });
    if (d) toast(mode === "own" ? "This program now drafts from its own playbook." : "This program now uses the Coupa playbook.");
  }

  if (!p.ready) return <p className="text-sm text-amber-800">Run the latest database update (go-live file 12) to turn this on.</p>;
  const over = body.length > PLAYBOOK_MAX;

  return (
    <div className="grid gap-4">
      <div className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3 text-sm ${p.mode === "own" && !live ? "border-amber-200 bg-amber-50" : "border-line bg-white"}`}>
        <p>
          <span className="font-medium">{p.mode === "own" ? "Drafts from its own playbook" : "Drafts from the Coupa playbook"}</span>
          <span className="block text-xs text-ink-500">{p.mode === "own" ? (live ? "The three Coupa plays do not apply here." : "Nothing can be drafted for this program until a playbook below is approved.") : "Redlining, renewals and guided buying, with their signal rules. Anything below adds to it."}</span>
        </p>
        {p.canManage ? <button className={`${btn} border border-line bg-white`} disabled={!!busy} onClick={() => void setMode(p.mode === "own" ? "standard" : "own")}>{p.mode === "own" ? "Use the Coupa playbook instead" : "Give it its own playbook"}</button> : null}
      </div>
      {live ? (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm">
          <p className="flex flex-wrap items-center gap-2 font-medium"><CheckCircle2 size={16} className="text-emerald-600" /> Live: {live.title} <span className="text-ink-500">v{live.versionNo}</span></p>
          <p className="mt-0.5 text-xs text-ink-500">Approved by {live.decidedByName ?? "a manager"} on {when(live.decidedAt)}{live.selfApproved ? " (their own version)" : ""}. Claude reads it with every new draft and re-plan for this program&apos;s accounts.</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button className={`${btn} border border-line bg-white`} onClick={() => setShowLive((x) => !x)}>{showLive ? "Hide" : "Read it"}</button>
            {p.canManage ? <button className={`${btn} border border-line bg-white`} onClick={async () => { if (p.mode === "own") { const d = await call("clone", { action: "clone", fromProgramId: p.id }); if (d) toast("New draft started, with the plays and signals copied."); } else startNew(live.title, live.body); }}>Start a new version from it</button> : null}
            {p.canManage ? <button className={`${btn} text-rose-700 hover:bg-rose-100`} disabled={!!busy} onClick={async () => { if (confirm("Switch this program's playbook off? Drafts go back to the team skill and the plays. The version is kept.")) { const d = await call("off", { action: "switch_off" }); if (d) toast("Switched off."); } }}>Switch off</button> : null}
          </div>
          {showLive ? <pre className="mt-3 max-h-80 overflow-auto whitespace-pre-wrap rounded-lg bg-white p-3 text-xs text-ink-700">{live.body}</pre> : null}
          {p.mode === "own" && showLive ? <div className="mt-3"><ProgramConfigEditor programId={p.id} versionId={live.id} initial={p.configs[live.id]?.config ?? null} editable={false} supported={p.configs[live.id]?.supported ?? false} /></div> : null}
          {p.mode === "own" && !p.configs[live.id]?.config ? <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">This playbook was approved before plays and signals could be set up, so accounts are not being rated against plays. Start a new version from it, build the plays and signals, and send it for approval.</p> : null}
        </div>
      ) : <p className="rounded-xl bg-canvas px-3 py-2 text-sm text-ink-700">No playbook for this program yet. Drafts use the team skill and the three plays, as they do for every program.</p>}

      {open.length ? (
        <ul className="grid gap-2">
          {open.map((v) => {
            const may = (a: "edit" | "submit" | "withdraw" | "approve" | "reject") => canDo(a, { status: v.status, submittedBy: v.submittedBy, createdBy: v.createdBy }, p.me);
            return (
              <li key={v.id} className="rounded-xl border border-line bg-white px-4 py-3 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-medium">{v.title} <span className="text-ink-400">v{v.versionNo}</span> <span className={`ml-1 rounded-full px-2 py-0.5 text-xs ${TONE[v.status]}`}>{STATUS_LABEL[v.status]}</span></p>
                  <span className="text-xs text-ink-400">{v.source === "written" ? "Written here" : v.source === "uploaded" ? `From ${v.sourceName ?? "a file"}` : `Copied from ${v.sourceName ?? "another program"}`} · {when(v.updatedAt)}</span>
                </div>
                {v.status === "pending" ? <p className="mt-1 text-xs text-ink-500">Sent by {v.submittedByName ?? "someone"}. {may("approve").ok ? "You can approve it." : "Someone else needs to approve it."}</p> : null}
                {v.status === "rejected" && v.decisionNote ? <p className="mt-1 text-xs text-rose-700">Sent back by {v.decidedByName ?? "a manager"}: {v.decisionNote}</p> : null}
                {p.mode === "own" ? (
                  <details className="mt-2" open={v.status === "draft" || v.status === "rejected"}>
                    <summary className="cursor-pointer text-xs font-medium text-brand-700">Plays, signals and outcome</summary>
                    <div className="mt-2"><ProgramConfigEditor key={v.id + v.updatedAt} programId={p.id} versionId={v.id} initial={p.configs[v.id]?.config ?? null} editable={p.canManage && may("edit").ok} supported={p.configs[v.id]?.supported ?? false} /></div>
                  </details>
                ) : null}
                {p.canManage ? (
                  <div className="mt-2 flex flex-wrap gap-2">
                    {may("edit").ok ? <button className={`${btn} border border-line`} onClick={() => startEdit(v)}>Edit</button> : null}
                    {may("submit").ok ? <button className={`${btn} bg-brand-600 text-white hover:bg-brand-700`} disabled={!!busy} onClick={() => void act(v, "submit")}>{busy === `submit-${v.id}` ? <Loader2 size={14} className="animate-spin" /> : null} Send for approval</button> : null}
                    {may("withdraw").ok ? <button className={`${btn} border border-line`} disabled={!!busy} onClick={() => void act(v, "withdraw")}>Pull back</button> : null}
                    {v.status === "pending" && may("approve").ok ? <button className={`${btn} bg-emerald-600 text-white hover:bg-emerald-700`} disabled={!!busy} onClick={() => void act(v, "approve")}>Approve</button> : null}
                    {v.status === "pending" && may("reject").ok ? <button className={`${btn} border border-line`} disabled={!!busy} onClick={() => void act(v, "reject")}>Send back</button> : null}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}

      {p.canManage && editing === null ? (
        <div className="flex flex-wrap items-center gap-2">
          <button className={`${btn} bg-brand-600 text-white hover:bg-brand-700`} onClick={() => startNew()}>Write a playbook</button>
          <input ref={file} type="file" accept={ACCEPT} className="hidden" onChange={(e) => void pick(e.target.files?.[0])} />
          <button className={`${btn} border border-line bg-white`} disabled={!!busy} onClick={() => file.current?.click()}>{busy === "read" ? <Loader2 size={14} className="animate-spin" /> : <FileUp size={14} />} Upload a file</button>
          {p.others.length ? (
            <span className="inline-flex items-center gap-2">
              <select className="rounded-xl border border-line bg-white px-2 py-1.5 text-sm" value={clone} onChange={(e) => setClone(e.target.value)}>{p.others.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select>
              <button className={`${btn} border border-line bg-white`} disabled={!!busy || !clone} onClick={async () => { const d = await call("clone", { action: "clone", fromProgramId: clone }); if (d) toast("Copied into a new draft."); }}><Copy size={14} /> Copy its playbook</button>
            </span>
          ) : null}
        </div>
      ) : null}

      {editing !== null ? (
        <div className="grid gap-3 rounded-xl border border-line bg-canvas p-4">
          <label className="grid gap-1.5 text-sm"><span className="font-medium">Title</span><input className={input} value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} placeholder="Pricing program, 2027 H1" /></label>
          <label className="grid gap-1.5 text-sm">
            <span className="font-medium">What should Claude know when it writes for this program?</span>
            <textarea className={`${input} min-h-64 font-mono text-[13px]`} value={body} onChange={(e) => setBody(e.target.value)}
              placeholder={"Who we sell to in this program and why they buy now.\nThe angle that works, in your words.\nProof we can use, and what we never say.\nTone: how a person here would say it out loud."} />
            <span className={`text-xs ${over ? "text-rose-700" : "text-ink-400"}`}>{body.length.toLocaleString()} of {PLAYBOOK_MAX.toLocaleString()} characters. Phone numbers and personal emails are removed on save.</span>
          </label>
          {err ? <p className="flex items-start gap-2 rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-700"><TriangleAlert size={16} className="mt-0.5 shrink-0" /> {err}</p> : null}
          <div className="flex gap-2">
            <button className={`${btn} bg-brand-600 text-white hover:bg-brand-700`} disabled={!!busy || !title.trim() || over} onClick={() => void save()}>{busy === "save" ? <Loader2 size={14} className="animate-spin" /> : null} Save draft</button>
            <button className={`${btn} border border-line bg-white`} onClick={() => { setEditing(null); setErr(null); }}>Cancel</button>
          </div>
        </div>
      ) : err ? <p className="flex items-start gap-2 rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-700"><TriangleAlert size={16} className="mt-0.5 shrink-0" /> {err}</p> : null}
      {notes.length ? <ul className="list-disc rounded-xl bg-amber-50 px-6 py-2 text-sm text-amber-800">{notes.map((n) => <li key={n}>{n}</li>)}</ul> : null}
    </div>
  );
}
