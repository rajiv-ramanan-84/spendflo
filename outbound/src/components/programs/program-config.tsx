"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, CircleAlert, Lightbulb, Loader2, Plus, Sparkles, Trash2 } from "lucide-react";
import { toast } from "@/components/settings/kit";
import { assessConfig, blocking, emptyConfig, type Gap, type ProgramConfig } from "@/lib/playbook/config-model";

type Props = { programId: string; versionId: string; initial: ProgramConfig | null; editable: boolean; supported: boolean };
type Hint = { added: string[]; assumptions: string[]; questions: string[]; cost: number | null };

const field = "w-full rounded-xl border border-line bg-white px-3 py-2 text-sm";
const small = "rounded-lg border border-line bg-white px-2 py-1.5 text-sm";
const btn = "inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-sm font-medium disabled:opacity-50";
const SECTION: Record<Gap["section"], string> = { outcome: "Outcome", audience: "Audience", plays: "Plays", signals: "Signals", levels: "Timing" };
const lines = (xs: string[]) => xs.join("\n");
const split = (s: string) => s.split("\n").map((x) => x.trim()).filter(Boolean);

/**
 * The program's plays, signals and outcome. It checks itself as you type, says what is missing, and can have Claude
 * propose the missing parts from the playbook text. Claude never saves anything: you change what is wrong, then save.
 */
export function ProgramConfigEditor({ programId, versionId, initial, editable, supported }: Props) {
  const router = useRouter();
  const [c, setC] = useState<ProgramConfig>(initial ?? emptyConfig());
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [hint, setHint] = useState<Hint | null>(null);
  const gaps = useMemo(() => assessConfig(c), [c]);
  const must = blocking(gaps);
  const nice = gaps.filter((g) => g.level === "recommended");
  const set = (f: (x: ProgramConfig) => ProgramConfig) => { setC((x) => f(x)); setDirty(true); };
  const empty = !c.plays.length && !c.signals.length;

  async function call(payload: Record<string, unknown>, key: string) {
    setBusy(key); setErr(null);
    const res = await fetch(`/api/programs/${programId}/playbook`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
    const d = await res.json().catch(() => ({ ok: false, error: "No response. Try again." }));
    setBusy(null);
    if (!d.ok) { setErr(d.error); return null; }
    return d;
  }
  async function suggest() {
    const d = await call({ action: "config_suggest", versionId, config: c }, "suggest");
    if (!d) return;
    setC(d.config); setDirty(true);
    setHint({ added: d.added, assumptions: d.assumptions, questions: d.questions, cost: d.cost });
    toast(d.added.length ? `Claude filled in ${d.added.length} thing${d.added.length === 1 ? "" : "s"}. Check them, then save.` : "Nothing more to suggest.");
  }
  async function save() {
    const d = await call({ action: "config_save", versionId, config: c }, "save");
    if (d) { setDirty(false); toast("Saved."); router.refresh(); }
  }

  if (!supported) return <p className="text-sm text-amber-800">Run the latest database update (go-live file 14) to set up plays and signals.</p>;

  const play = (i: number, patch: Partial<ProgramConfig["plays"][number]>) => set((x) => ({ ...x, plays: x.plays.map((p, j) => (j === i ? { ...p, ...patch } : p)) }));
  const sig = (i: number, patch: Partial<ProgramConfig["signals"][number]>) => set((x) => ({ ...x, signals: x.signals.map((p, j) => (j === i ? { ...p, ...patch } : p)) }));
  const nextCode = () => { let i = 1; while (c.plays.some((p) => p.code === `P${i}`)) i++; return `P${i}`; };
  const nextSig = (code: string) => { let i = 1; while (c.signals.some((s) => s.id === `${code}.S${i}`)) i++; return `${code}.S${i}`; };
  const ro = !editable;

  return (
    <div className="grid gap-4 rounded-xl border border-line bg-white p-4 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="font-medium">Plays, signals and outcome</p>
          <p className="text-xs text-ink-500">What this program sells, who is ready to hear it, and what a win is. This replaces the Coupa plays for this program.</p>
        </div>
        {editable ? (
          <button className={`${btn} border border-brand-200 bg-brand-50 text-brand-700 hover:bg-brand-100`} disabled={!!busy} onClick={() => void suggest()}>
            {busy === "suggest" ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} />} {empty ? "Build from my playbook" : "Fill the gaps with Claude"}
          </button>
        ) : null}
      </div>

      <div className={`rounded-xl px-3 py-2 ${must.length ? "bg-amber-50 text-amber-900" : "bg-emerald-50 text-emerald-900"}`}>
        {must.length ? (
          <>
            <p className="flex items-center gap-2 font-medium"><CircleAlert size={16} /> {must.length} thing{must.length === 1 ? "" : "s"} needed before this can go for approval</p>
            <ul className="mt-1 grid gap-1">{must.map((g) => <li key={g.id}><span className="text-xs font-semibold uppercase tracking-wide opacity-70">{SECTION[g.section]}</span> {g.message} <span className="opacity-70">{g.fix}</span></li>)}</ul>
          </>
        ) : <p className="flex items-center gap-2 font-medium"><CheckCircle2 size={16} /> Complete enough to run outbound.{nice.length ? ` ${nice.length} suggestion${nice.length === 1 ? "" : "s"} below would make it stronger.` : ""}</p>}
      </div>
      {nice.length ? (
        <details className="rounded-xl bg-canvas px-3 py-2">
          <summary className="cursor-pointer font-medium text-ink-700"><Lightbulb size={14} className="mr-1 inline" /> {nice.length} way{nice.length === 1 ? "" : "s"} to make it stronger</summary>
          <ul className="mt-1 grid gap-1 text-ink-700">{nice.map((g) => <li key={g.id}><span className="text-xs font-semibold uppercase tracking-wide text-ink-400">{SECTION[g.section]}</span> {g.message} <span className="text-ink-500">{g.fix}</span></li>)}</ul>
        </details>
      ) : null}

      {hint ? (
        <div className="grid gap-2 rounded-xl border border-brand-200 bg-brand-50 px-3 py-2">
          <p className="font-medium text-brand-700">Claude&apos;s suggestions are in, not saved yet. Read them, change what is off.</p>
          {hint.added.length ? <p className="text-ink-700"><span className="font-medium">Added:</span> {hint.added.join(" · ")}</p> : null}
          {hint.assumptions.length ? <div><p className="font-medium text-ink-700">Claude assumed, so please check</p><ul className="list-disc pl-5 text-ink-700">{hint.assumptions.map((a) => <li key={a}>{a}</li>)}</ul></div> : null}
          {hint.questions.length ? <div><p className="font-medium text-ink-700">Only you can answer</p><ul className="list-disc pl-5 text-ink-700">{hint.questions.map((a) => <li key={a}>{a}</li>)}</ul></div> : null}
        </div>
      ) : null}

      <fieldset disabled={ro} className="grid gap-4 disabled:opacity-80">
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="grid gap-1"><span className="font-medium">What is a win for this program?</span><input className={field} value={c.goal} maxLength={300} onChange={(e) => set((x) => ({ ...x, goal: e.target.value }))} placeholder="A discovery meeting with a contract manager" /></label>
          <label className="grid gap-1"><span className="font-medium">Dashboard name for the win</span><input className={field} value={c.winLabel} maxLength={60} onChange={(e) => set((x) => ({ ...x, winLabel: e.target.value }))} placeholder="Discovery meeting booked" /></label>
          <label className="grid gap-1"><span className="font-medium">Who we write to</span><textarea className={`${field} min-h-20`} value={c.audience.who} maxLength={600} onChange={(e) => set((x) => ({ ...x, audience: { ...x.audience, who: e.target.value } }))} placeholder="Heads of legal ops and contract managers at manufacturers with 500+ employees" /></label>
          <label className="grid gap-1"><span className="font-medium">What rules an account out</span><textarea className={`${field} min-h-20`} value={c.audience.disqualifiers} maxLength={600} onChange={(e) => set((x) => ({ ...x, audience: { ...x.audience, disqualifiers: e.target.value } }))} placeholder="Under 100 employees, no in-house legal team, existing competitor under contract" /></label>
        </div>

        <div className="grid gap-3">
          <div className="flex items-center justify-between"><p className="font-medium">Plays</p>{!ro && c.plays.length < 8 ? <button type="button" className={`${btn} border border-line`} onClick={() => set((x) => ({ ...x, plays: [...x.plays, { code: nextCode(), name: "", short: "", pitch: "", outcome: "", proof: [], personas: [], avoid: [] }] }))}><Plus size={14} /> Add a play</button> : null}</div>
          {c.plays.map((p, i) => (
            <div key={i} className="grid gap-2 rounded-xl border border-line bg-canvas p-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-full bg-white px-2 py-0.5 text-xs font-semibold ring-1 ring-line">{p.code}</span>
                <input className={`${small} min-w-48 flex-1`} value={p.name} maxLength={80} placeholder="Play name, for example Contract intake" onChange={(e) => play(i, { name: e.target.value, short: p.short || e.target.value.slice(0, 30) })} />
                <input className={`${small} w-36`} value={p.short} maxLength={30} placeholder="Short name" onChange={(e) => play(i, { short: e.target.value })} />
                {!ro ? <button type="button" aria-label={`Remove ${p.name || p.code}`} className="rounded-lg p-1.5 text-ink-400 hover:bg-white hover:text-rose-700" onClick={() => set((x) => ({ ...x, plays: x.plays.filter((_, j) => j !== i), signals: x.signals.map((s) => ({ ...s, feeds: s.feeds.filter((f) => f !== p.code) })).filter((s) => s.feeds.length) }))}><Trash2 size={15} /></button> : null}
              </div>
              <textarea className={`${field} min-h-16`} value={p.pitch} maxLength={600} placeholder="What we offer on this play, in a sentence or two" onChange={(e) => play(i, { pitch: e.target.value })} />
              <input className={field} value={p.outcome} maxLength={300} placeholder="What the buyer gains" onChange={(e) => play(i, { outcome: e.target.value })} />
              <div className="grid gap-2 sm:grid-cols-3">
                <label className="grid gap-1 text-xs text-ink-500">Write to (one per line)<textarea className={`${field} min-h-20`} value={lines(p.personas)} onChange={(e) => play(i, { personas: split(e.target.value) })} /></label>
                <label className="grid gap-1 text-xs text-ink-500">Proof we can use (one per line)<textarea className={`${field} min-h-20`} value={lines(p.proof)} onChange={(e) => play(i, { proof: split(e.target.value) })} /></label>
                <label className="grid gap-1 text-xs text-ink-500">Never say (one per line)<textarea className={`${field} min-h-20`} value={lines(p.avoid)} onChange={(e) => play(i, { avoid: split(e.target.value) })} /></label>
              </div>
            </div>
          ))}
        </div>

        <div className="grid gap-3">
          <div className="flex items-center justify-between"><p className="font-medium">Signals</p>{!ro && c.plays.length ? <button type="button" className={`${btn} border border-line`} onClick={() => set((x) => ({ ...x, signals: [...x.signals, { id: nextSig(x.plays[0].code), name: "", find: "", kind: "Direct", feeds: [x.plays[0].code], fact: false }] }))}><Plus size={14} /> Add a signal</button> : null}</div>
          {!c.plays.length ? <p className="text-ink-500">Add a play first. Signals feed plays.</p> : null}
          {c.signals.length ? (
            <div className="overflow-x-auto rounded-xl border border-line">
              <table className="w-full min-w-[760px] text-sm">
                <thead><tr className="bg-canvas text-left text-[11px] font-semibold uppercase tracking-wider text-ink-400"><th className="px-2 py-2">ID</th><th className="px-2 py-2">Signal</th><th className="px-2 py-2">Where to find it</th><th className="px-2 py-2">Type</th><th className="px-2 py-2">Feeds</th><th className="px-2 py-2">Fact</th><th /></tr></thead>
                <tbody>{c.signals.map((s, i) => (
                  <tr key={i} className="border-t border-line align-top">
                    <td className="px-2 py-1.5"><input className={`${small} w-20 font-mono`} value={s.id} onChange={(e) => sig(i, { id: e.target.value.toUpperCase().replace(/\s/g, "") })} /></td>
                    <td className="px-2 py-1.5"><input className={`${small} w-full`} value={s.name} maxLength={100} placeholder="Hiring a contract manager" onChange={(e) => sig(i, { name: e.target.value })} /></td>
                    <td className="px-2 py-1.5"><input className={`${small} w-full`} value={s.find} maxLength={300} placeholder="Job boards, LinkedIn" onChange={(e) => sig(i, { find: e.target.value })} /></td>
                    <td className="px-2 py-1.5"><select className={small} value={s.kind} onChange={(e) => sig(i, { kind: e.target.value as "Direct" | "Context" })}><option>Direct</option><option>Context</option></select></td>
                    <td className="px-2 py-1.5"><div className="flex flex-wrap gap-1">{c.plays.map((p) => <label key={p.code} className="inline-flex items-center gap-1 text-xs"><input type="checkbox" checked={s.feeds.includes(p.code)} onChange={(e) => sig(i, { feeds: e.target.checked ? [...s.feeds, p.code] : s.feeds.filter((f) => f !== p.code) })} />{p.short || p.code}</label>)}</div></td>
                    <td className="px-2 py-1.5"><input type="checkbox" aria-label="A fit fact, not a trigger" checked={s.fact} onChange={(e) => sig(i, { fact: e.target.checked })} /></td>
                    <td className="px-2 py-1.5">{!ro ? <button type="button" aria-label={`Remove ${s.id}`} className="rounded-lg p-1.5 text-ink-400 hover:text-rose-700" onClick={() => set((x) => ({ ...x, signals: x.signals.filter((_, j) => j !== i) }))}><Trash2 size={15} /></button> : null}</td>
                  </tr>))}</tbody>
              </table>
            </div>
          ) : null}
          <p className="text-xs text-ink-500">Direct signals point straight at the need. Context signals raise the odds. A fit fact (company size, team size) is shown but never counts as a trigger. Researchers write them in the sheet as <span className="font-mono">{c.signals[0]?.id ?? "P1.S1"} | 2027-02-03 | what they found | link | Confirmed</span>.</p>
        </div>

        <div className="grid gap-2 sm:grid-cols-2">
          <label className="grid gap-1"><span className="font-medium">A signal counts as fresh for (days)</span><input type="number" className={field} value={c.freshDays} min={14} max={365} onChange={(e) => set((x) => ({ ...x, freshDays: Number(e.target.value) || 90 }))} /></label>
          <label className="grid gap-1"><span className="font-medium">and as aging until (days)</span><input type="number" className={field} value={c.agingDays} min={30} max={730} onChange={(e) => set((x) => ({ ...x, agingDays: Number(e.target.value) || 180 }))} /></label>
        </div>
      </fieldset>

      {err ? <p role="alert" className="rounded-xl bg-rose-50 px-3 py-2 text-rose-700">{err}</p> : null}
      {editable ? (
        <div className="flex flex-wrap items-center gap-2">
          <button className={`${btn} bg-brand-600 text-white hover:bg-brand-700`} disabled={!!busy || !dirty} onClick={() => void save()}>{busy === "save" ? <Loader2 size={14} className="animate-spin" /> : null} Save plays and signals</button>
          {dirty ? <span className="text-xs text-amber-800">Unsaved changes. Save before sending for approval.</span> : null}
        </div>
      ) : null}
    </div>
  );
}
