"use client";

import { useState } from "react";
import Link from "next/link";
import { CheckCircle2, Circle, ClipboardCopy } from "lucide-react";
import { toast } from "@/components/settings/kit";

type Item = { key: string; label: string; ok: boolean; hint: string; href: string | null };
export type Person = { id: string; name: string; email: string; roleLabel: string; ready: boolean; done: number; items: Item[]; welcome: string };

/** Who is set up and who is not, with the welcome message ready to paste. */
export function TeamPanel({ people }: { people: Person[] }) {
  const [open, setOpen] = useState<string | null>(people.find((p) => !p.ready)?.id ?? null);
  async function copy(p: Person) {
    try { await navigator.clipboard.writeText(p.welcome); toast(`Welcome message for ${p.name.split(" ")[0]} copied.`); }
    catch { toast("Could not copy. Select the text and copy it."); }
  }
  return (
    <ul className="divide-y divide-line">
      {people.map((p) => (
        <li key={p.id} className="py-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <button className="flex items-center gap-3 text-left" onClick={() => setOpen(open === p.id ? null : p.id)} aria-expanded={open === p.id}>
              {p.ready ? <CheckCircle2 size={18} className="text-emerald-600" /> : <Circle size={18} className="text-amber-500" />}
              <span>
                <span className="block text-sm font-medium">{p.name} <span className="font-normal text-ink-400">{p.roleLabel}</span></span>
                <span className="block text-xs text-ink-500">{p.ready ? "Set up and ready to work" : `${p.items.filter((i) => !i.ok).slice(0, 3).map((i) => i.label).join(", ")} still to do`} · {p.done} of {p.items.length}</span>
              </span>
            </button>
            <button onClick={() => void copy(p)} className="inline-flex items-center gap-1.5 rounded-xl border border-line bg-white px-3 py-1.5 text-sm font-medium hover:bg-canvas"><ClipboardCopy size={14} /> Copy welcome message</button>
          </div>
          {open === p.id ? (
            <ul className="mt-3 grid gap-1.5 pl-8 text-sm sm:grid-cols-2">
              {p.items.map((i) => (
                <li key={i.key} className="flex items-start gap-2">
                  {i.ok ? <CheckCircle2 size={15} className="mt-0.5 shrink-0 text-emerald-600" /> : <Circle size={15} className="mt-0.5 shrink-0 text-amber-500" />}
                  <span><span className={i.ok ? "text-ink-700" : "font-medium"}>{i.label}</span>{i.ok ? null : <span className="block text-xs text-ink-500">{i.hint}{i.href ? <> <Link href={i.href} className="font-medium text-brand-700 hover:underline">Open</Link></> : null}</span>}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </li>
      ))}
    </ul>
  );
}
