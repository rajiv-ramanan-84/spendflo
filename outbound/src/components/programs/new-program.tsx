"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/settings/kit";

export function NewProgram() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function create() {
    setBusy(true); setErr(null);
    const res = await fetch("/api/programs", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name, description }) });
    const d = await res.json().catch(() => ({ ok: false, error: "No response. Try again." }));
    setBusy(false);
    if (!d.ok) return setErr(d.error);
    toast("Program created.");
    router.push(`/settings/programs/${d.id}`);
  }

  if (!open) return <Button variant="secondary" onClick={() => setOpen(true)}><Plus size={15} /> New program</Button>;
  return (
    <div className="grid w-full max-w-md gap-2 rounded-xl border border-line bg-white p-4 text-sm shadow-[var(--shadow-soft)]">
      <input autoFocus value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="Name, for example Pricing analysts" className="rounded-xl border border-line px-3 py-2" />
      <input value={description} onChange={(e) => setDescription(e.target.value)} maxLength={500} placeholder="What is it for? (optional)" className="rounded-xl border border-line px-3 py-2" />
      {err ? <p role="alert" className="text-rose-700">{err}</p> : null}
      <div className="flex gap-2"><Button disabled={busy || name.trim().length < 2} onClick={create}>{busy ? "Creating..." : "Create"}</Button><Button variant="secondary" onClick={() => setOpen(false)}>Cancel</Button></div>
      <p className="text-xs text-ink-400">A new program starts empty. Its accounts come from its own sheet in the next release.</p>
    </div>
  );
}
