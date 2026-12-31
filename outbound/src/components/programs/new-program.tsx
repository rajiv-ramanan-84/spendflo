"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { FileUp, Loader2, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/settings/kit";
import { extractText, ACCEPT } from "@/lib/agent/extract";
import { PLAYBOOK_MAX } from "@/lib/programs/playbook-rules";

type Mode = "standard" | "own" | null;

/** Two steps: name it, then confirm which playbook it drafts from. The second step cannot be skipped. */
export function NewProgram() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<1 | 2>(1);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [mode, setMode] = useState<Mode>(null);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [fileName, setFileName] = useState<string | null>(null);
  const [submit, setSubmit] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);

  async function pick(f: File | undefined) {
    if (!f) return;
    setBusy("read"); setErr(null);
    try {
      const { text } = await extractText(f);
      if (!text.trim()) throw new Error("No text could be read from that file. If it is a scan, paste the text instead.");
      setBody(text.slice(0, PLAYBOOK_MAX + 1)); setFileName(f.name); if (!title) setTitle(f.name.replace(/\.[^.]+$/, "").slice(0, 120));
    } catch (e) { setErr((e as Error).message); }
    setBusy(null);
    if (file.current) file.current.value = "";
  }

  async function create() {
    setBusy("create"); setErr(null);
    const playbook = mode === "own" && body.trim() ? { title: title.trim() || name.trim(), body, source: fileName ? "uploaded" : "written", sourceName: fileName, submit } : null;
    const res = await fetch("/api/programs", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name, description, playbookMode: mode, playbook }) });
    const d = await res.json().catch(() => ({ ok: false, error: "No response. Try again." }));
    setBusy(null);
    if (!d.ok) return setErr(d.error);
    toast(mode === "own" ? (d.submitted ? "Program created. The playbook is waiting for approval." : d.playbookId ? "Program created. The playbook is saved as a draft." : "Program created. Add its playbook before it can draft.") : "Program created on the Coupa playbook.");
    router.push(`/settings/programs/${d.id}`);
  }

  if (!open) return <Button variant="secondary" onClick={() => setOpen(true)}><Plus size={15} /> New program</Button>;
  const card = (m: "standard" | "own", head: string, sub: string) => (
    <label className={`flex cursor-pointer items-start gap-3 rounded-xl border px-3.5 py-3 ${mode === m ? "border-brand-500 bg-brand-50" : "border-line bg-white hover:bg-canvas"}`}>
      <input type="radio" name="pb" className="mt-1 accent-brand-500" checked={mode === m} onChange={() => setMode(m)} />
      <span><span className="block font-medium">{head}</span><span className="block text-xs text-ink-500">{sub}</span></span>
    </label>
  );
  return (
    <div className="grid w-full max-w-lg gap-3 rounded-xl border border-line bg-white p-4 text-sm shadow-[var(--shadow-soft)]">
      <p className="text-xs font-medium uppercase tracking-wide text-ink-400">Step {step} of 2</p>
      {step === 1 ? (
        <>
          <input autoFocus value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="Name, for example Contract managers" className="rounded-xl border border-line px-3 py-2" />
          <input value={description} onChange={(e) => setDescription(e.target.value)} maxLength={500} placeholder="What is it for? (optional)" className="rounded-xl border border-line px-3 py-2" />
          <div className="flex gap-2"><Button disabled={name.trim().length < 2} onClick={() => setStep(2)}>Next: playbook</Button><Button variant="secondary" onClick={() => setOpen(false)}>Cancel</Button></div>
        </>
      ) : (
        <>
          <div>
            <p className="font-medium">Which playbook should {name.trim() || "this program"} draft from?</p>
            <p className="mt-0.5 text-xs text-ink-500">The plays, signals and message guidance differ by program, so this is a choice you make each time.</p>
          </div>
          {card("standard", "Use the Coupa playbook", "The three plays we run today: redlining, renewals and guided buying, with their signal rules.")}
          {card("own", "This program has its own playbook", "Its own plays and message guidance. Drafts use only this playbook, never the Coupa plays, and start once a manager approves it.")}
          {mode === "own" ? (
            <div className="grid gap-2 rounded-xl bg-canvas p-3">
              <input ref={file} type="file" accept={ACCEPT} className="hidden" onChange={(e) => void pick(e.target.files?.[0])} />
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" onClick={() => file.current?.click()} disabled={!!busy} className="inline-flex items-center gap-1.5 rounded-xl border border-line bg-white px-3 py-1.5 font-medium hover:bg-canvas">{busy === "read" ? <Loader2 size={14} className="animate-spin" /> : <FileUp size={14} />} Upload the playbook</button>
                <span className="text-xs text-ink-500">{fileName ? `Read ${fileName}` : "PDF, Word, PowerPoint or text. Or paste it below, or add it later."}</span>
              </div>
              <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} placeholder="Title, for example Contract manager playbook" className="rounded-xl border border-line bg-white px-3 py-2" />
              <textarea value={body} onChange={(e) => setBody(e.target.value)} placeholder="Who we sell to, the plays, the signals that matter, proof we can use, what we never say." className="min-h-32 rounded-xl border border-line bg-white px-3 py-2 font-mono text-[13px]" />
              <p className={`text-xs ${body.length > PLAYBOOK_MAX ? "text-rose-700" : "text-ink-400"}`}>{body.length.toLocaleString()} of {PLAYBOOK_MAX.toLocaleString()} characters. Phone numbers and personal emails are removed.</p>
              {body.trim() ? <label className="flex items-center gap-2"><input type="checkbox" className="accent-brand-500" checked={submit} onChange={(e) => setSubmit(e.target.checked)} /> Send it for approval now</label> : <p className="text-xs text-amber-800">Without a playbook this program cannot draft yet. You can add one from its page.</p>}
            </div>
          ) : null}
          {err ? <p role="alert" className="text-rose-700">{err}</p> : null}
          <div className="flex gap-2"><Button disabled={!!busy || !mode || (mode === "own" && body.length > PLAYBOOK_MAX)} onClick={create}>{busy === "create" ? "Creating..." : "Create program"}</Button><Button variant="secondary" onClick={() => { setStep(1); setErr(null); }}>Back</Button></div>
        </>
      )}
    </div>
  );
}
