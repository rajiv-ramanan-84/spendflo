import { cn } from "@/lib/cn";
import type { CutRow, Goal, PaceState, PersonaRow, WeekRow } from "@/lib/programs/dashboard";

const PACE: Record<PaceState, { label: string; cls: string }> = {
  no_target: { label: "No target", cls: "bg-canvas text-ink-500" },
  not_started: { label: "Not started", cls: "bg-canvas text-ink-500" },
  ahead: { label: "Ahead", cls: "bg-emerald-50 text-emerald-800" },
  on_track: { label: "On track", cls: "bg-emerald-50 text-emerald-800" },
  behind: { label: "Behind", cls: "bg-rose-50 text-rose-800" },
  ended_hit: { label: "Hit", cls: "bg-emerald-50 text-emerald-800" },
  ended_missed: { label: "Missed", cls: "bg-rose-50 text-rose-800" },
};
const BAR: Record<PaceState, string> = { no_target: "bg-brand-300", not_started: "bg-brand-300", ahead: "bg-emerald-500", on_track: "bg-emerald-500", behind: "bg-rose-500", ended_hit: "bg-emerald-500", ended_missed: "bg-rose-500" };

export function PaceChip({ state }: { state: PaceState }) {
  return <span className={cn("rounded-full px-2.5 py-0.5 text-xs font-medium", PACE[state].cls)}>{PACE[state].label}</span>;
}

/** One goal: the number, the target, a bar with a tick where today should be, and the pace. */
export function GoalCard({ g }: { g: Goal }) {
  const fmt = (n: number) => (g.unit === "pct" ? `${Math.round(n)}%` : Math.round(n).toLocaleString());
  const target = g.target ?? 0;
  const w = target ? Math.min(100, (g.actual / target) * 100) : 0;
  const tick = g.pace.expected !== null && target ? Math.min(100, (g.pace.expected / target) * 100) : null;
  return (
    <div className="rounded-[var(--radius-card)] border border-line bg-white px-4 py-4 shadow-[var(--shadow-soft)]">
      <div className="flex items-center justify-between gap-2 text-xs font-medium text-ink-500"><span>{g.label}</span><PaceChip state={g.pace.state} /></div>
      <div className="mt-1 flex items-baseline gap-1.5">
        <span className="text-[28px] font-semibold tabular-nums leading-tight text-ink-900">{fmt(g.actual)}</span>
        {g.target ? <span className="text-sm text-ink-400">of {fmt(g.target)}</span> : null}
      </div>
      {g.target ? (
        <div className="relative mt-3 h-2 rounded-full bg-canvas" role="img" aria-label={`${fmt(g.actual)} of ${fmt(g.target)}${g.pace.expected !== null ? `, about ${fmt(g.pace.expected)} expected by today` : ""}`}>
          <div className={cn("h-2 rounded-full", BAR[g.pace.state])} style={{ width: `${w}%` }} />
          {tick !== null ? <div className="absolute -top-1 h-4 w-0.5 rounded bg-ink-700" style={{ left: `calc(${tick}% - 1px)` }} title="Where today should be" /> : null}
        </div>
      ) : <p className="mt-3 text-xs text-ink-400">Set a target in the program&apos;s settings to see pace.</p>}
      {g.pace.expected !== null && g.target && g.pace.state !== "not_started" && g.pace.state !== "ended_hit" && g.pace.state !== "ended_missed" ? <p className="mt-1.5 text-xs text-ink-400">About {fmt(g.pace.expected)} expected by today</p> : null}
    </div>
  );
}

export function Trend({ weeks }: { weeks: WeekRow[] }) {
  const max = Math.max(1, ...weeks.flatMap((w) => [w.replies, w.meetings]));
  const done = Math.max(1, ...weeks.map((w) => w.done));
  return (
    <div className="p-5">
      <div className="flex h-36 items-end gap-2">
        {weeks.map((w) => (
          <div key={w.weekStart} className="group relative flex h-full flex-1 flex-col justify-end gap-1">
            <div className="pointer-events-none absolute -top-10 left-1/2 z-10 hidden -translate-x-1/2 whitespace-nowrap rounded-lg bg-ink-900 px-2.5 py-1.5 text-xs text-white shadow-lg group-hover:block">
              Week of {w.weekStart.slice(5)}: {w.replies} replies, {w.meetings} meetings, {w.done} steps done
            </div>
            <div className="flex flex-1 items-end justify-center gap-1">
              <div className="w-1/3 rounded-t bg-eng-replied" style={{ height: `${(w.replies / max) * 100}%`, minHeight: w.replies ? 3 : 0 }} />
              <div className="w-1/3 rounded-t bg-eng-meeting" style={{ height: `${(w.meetings / max) * 100}%`, minHeight: w.meetings ? 3 : 0 }} />
            </div>
            <div className="h-1.5 rounded bg-brand-200" style={{ width: `${Math.max(w.done ? 8 : 0, (w.done / done) * 100)}%`, alignSelf: "center" }} />
          </div>
        ))}
      </div>
      <div className="mt-2 flex gap-2 text-[11px] text-ink-400">{weeks.map((w) => <span key={w.weekStart} className="flex-1 text-center tabular-nums">{w.weekStart.slice(5)}</span>)}</div>
      <div className="mt-3 flex flex-wrap gap-4 text-xs text-ink-500">
        <span className="inline-flex items-center gap-1.5"><i className="h-2.5 w-2.5 rounded-sm bg-eng-replied" /> Replies</span>
        <span className="inline-flex items-center gap-1.5"><i className="h-2.5 w-2.5 rounded-sm bg-eng-meeting" /> Meetings</span>
        <span className="inline-flex items-center gap-1.5"><i className="h-1.5 w-4 rounded bg-brand-200" /> Steps done (relative)</span>
      </div>
    </div>
  );
}

export function CutTable({ rows, empty = "Nothing to show yet." }: { rows: CutRow[]; empty?: string }) {
  if (!rows.length) return <p className="px-5 pb-5 pt-3 text-sm text-ink-500">{empty}</p>;
  return (
    <table className="mt-3 w-full text-sm">
      <thead><tr className="text-left text-xs text-ink-400"><th className="px-5 py-2 font-medium">&nbsp;</th><th className="px-2 py-2 text-right font-medium">Accounts</th><th className="px-2 py-2 text-right font-medium">Replies</th><th className="px-2 py-2 text-right font-medium">Meetings</th><th className="px-5 py-2 text-right font-medium">Penetration</th></tr></thead>
      <tbody className="divide-y divide-line border-t border-line">
        {rows.map((r) => (
          <tr key={r.label}>
            <td className="px-5 py-2.5 font-medium">{r.label}</td>
            <td className="px-2 py-2.5 text-right tabular-nums">{r.accounts}</td>
            <td className="px-2 py-2.5 text-right tabular-nums">{r.replies}</td>
            <td className="px-2 py-2.5 text-right tabular-nums">{r.meetings}</td>
            <td className="px-5 py-2.5 text-right font-semibold tabular-nums">{r.penetration}%</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function PersonaTable({ rows }: { rows: PersonaRow[] }) {
  if (!rows.length) return <p className="px-5 pb-5 pt-3 text-sm text-ink-500">No people reached yet.</p>;
  return (
    <table className="mt-3 w-full text-sm">
      <thead><tr className="text-left text-xs text-ink-400"><th className="px-5 py-2 font-medium">Persona</th><th className="px-2 py-2 text-right font-medium">People</th><th className="px-2 py-2 text-right font-medium">Reached</th><th className="px-2 py-2 text-right font-medium">Replied</th><th className="px-5 py-2 text-right font-medium">Rate</th></tr></thead>
      <tbody className="divide-y divide-line border-t border-line">
        {rows.map((r) => (
          <tr key={r.label}>
            <td className="px-5 py-2.5 font-medium">{r.label}</td>
            <td className="px-2 py-2.5 text-right tabular-nums">{r.people}</td>
            <td className="px-2 py-2.5 text-right tabular-nums">{r.reached}</td>
            <td className="px-2 py-2.5 text-right tabular-nums">{r.replied}</td>
            <td className="px-5 py-2.5 text-right font-semibold tabular-nums">{r.reached ? `${r.rate}%` : "–"}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
