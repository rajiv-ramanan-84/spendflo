import { z } from "zod";

/**
 * A catalog is the vocabulary the gate reads: which plays exist, which signals feed them, how a signal ID looks in the
 * Sheet. The Coupa playbook has a fixed one (catalog.ts). A program with its own playbook gets one built from its
 * approved configuration. Pure.
 */

export type CatSignal = { id: string; name: string; kind: "Direct" | "Context"; feeds: string[]; fact: boolean; event: boolean };

export interface Catalog {
  kind: "coupa" | "program";
  codes: readonly string[];
  signalDef(id: string): CatSignal | undefined;
  job(code: string): string;
  name(code: string): string;
  short(code: string): string;
  /** Finds signal IDs inside Sheet text. */
  idRe: RegExp;
  /** The owner's outreach note breaking a tie between plays. */
  angle(note: string | null | undefined): string | null;
}

/* ---------- the configuration a program owns ---------- */

const Id = z.string().trim().toUpperCase().regex(/^[A-Z][A-Z0-9]{0,5}(\.[A-Z0-9]{1,6})?$/, "Use a short code such as P1 or P1.S1");
const Text = (max: number) => z.string().trim().max(max);

export const PlaySchema = z.object({
  code: Id,
  name: Text(80),
  short: Text(30),
  /** What the program is selling on this play, in a sentence or two. */
  pitch: Text(600),
  /** The outcome this play is trying to earn for the buyer, in plain words. */
  outcome: Text(300),
  /** Proof Claude may use. Nothing outside this list is claimed. */
  proof: z.array(Text(300)).max(12).default([]),
  /** Who we write to for this play (persona names). */
  personas: z.array(Text(80)).max(10).default([]),
  /** Things never to say on this play. */
  avoid: z.array(Text(200)).max(12).default([]),
});
export const SignalSchema = z.object({
  id: Id,
  name: Text(100),
  /** Where to look for it. */
  find: Text(300),
  kind: z.enum(["Direct", "Context"]),
  feeds: z.array(Id).min(1).max(6),
  /** A slow fact about the account (size, team). Shown, never counted as a trigger. */
  fact: z.boolean().default(false),
});
export const ProgramConfigSchema = z.object({
  /** What success means for this program, for example "A discovery meeting with a contract manager". */
  goal: Text(300),
  /** What counts as the win on the dashboard, one short phrase: "Discovery meeting booked". */
  winLabel: Text(60),
  audience: z.object({ who: Text(600), disqualifiers: Text(600).default("") }),
  plays: z.array(PlaySchema).max(8),
  signals: z.array(SignalSchema).max(60),
  /** Days a signal counts as fresh, and as aging. Defaults match the Coupa playbook. */
  freshDays: z.number().int().min(14).max(365).default(90),
  agingDays: z.number().int().min(30).max(730).default(180),
});
export type ProgramConfig = z.infer<typeof ProgramConfigSchema>;
export type PlayConfig = z.infer<typeof PlaySchema>;

export const emptyConfig = (): ProgramConfig => ({ goal: "", winLabel: "", audience: { who: "", disqualifiers: "" }, plays: [], signals: [], freshDays: 90, agingDays: 180 });

/** Never throws: an unreadable saved config reads as no config. */
export function readConfig(raw: unknown): ProgramConfig | null {
  if (!raw || typeof raw !== "object") return null;
  const r = ProgramConfigSchema.safeParse(raw);
  return r.success ? r.data : null;
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 40) || "play";

export function catalogFromConfig(c: ProgramConfig): Catalog {
  const sigs = new Map(c.signals.map((s) => [s.id, s]));
  const plays = new Map(c.plays.map((p) => [p.code, p]));
  // Longest IDs first so P1.S10 is not read as P1.S1. IDs may be written with spaces around the dot.
  const ids = [...sigs.keys()].sort((a, b) => b.length - a.length).map((id) => esc(id).replace("\\.", "\\s?\\.\\s?"));
  return {
    kind: "program",
    codes: c.plays.map((p) => p.code),
    signalDef: (id) => {
      const s = sigs.get(id.toUpperCase());
      return s ? { id: s.id, name: s.name, kind: s.kind, feeds: s.feeds.filter((f) => plays.has(f)), fact: s.fact, event: false } : undefined;
    },
    job: (code) => slug(plays.get(code)?.name ?? code),
    name: (code) => plays.get(code)?.name ?? code,
    short: (code) => plays.get(code)?.short || plays.get(code)?.name || code,
    idRe: ids.length ? new RegExp(`\\b(${ids.join("|")})\\b`, "i") : /(?!)/,
    angle: (note) => {
      const t = (note ?? "").toLowerCase();
      if (!t) return null;
      return c.plays.find((p) => [p.name, p.short].some((w) => w.length >= 4 && t.includes(w.toLowerCase())))?.code ?? null;
    },
  };
}

/* ---------- is it complete enough to run outbound? ---------- */

export type Gap = { id: string; level: "required" | "recommended"; section: "outcome" | "audience" | "plays" | "signals" | "levels"; message: string; fix: string };

/**
 * What a program needs before outbound can run well. Required gaps block approval. Recommended gaps are shown and can
 * be filled with Claude's suggestions. Pure.
 */
export function assessConfig(c: ProgramConfig | null): Gap[] {
  if (!c) return [{ id: "config", level: "required", section: "plays", message: "No plays or signals are set up for this program yet.", fix: "Build them from the playbook text, or add them by hand." }];
  const g: Gap[] = [];
  const need = (id: string, section: Gap["section"], message: string, fix: string) => g.push({ id, level: "required", section, message, fix });
  const want = (id: string, section: Gap["section"], message: string, fix: string) => g.push({ id, level: "recommended", section, message, fix });

  if (c.goal.trim().length < 10) need("goal", "outcome", "The outcome is missing. Say what a win looks like for this program.", "For example: a discovery meeting with a contract manager.");
  if (!c.winLabel.trim()) need("winLabel", "outcome", "The win label is missing. It is the name shown on the dashboard.", "For example: Discovery meeting booked.");
  if (c.audience.who.trim().length < 10) need("audience", "audience", "Who we write to is missing.", "Name the titles and the kind of company.");
  if (!c.audience.disqualifiers.trim()) want("disqualifiers", "audience", "No disqualifiers. Without them every account looks like a fit.", "List what rules an account out.");
  if (!c.plays.length) need("plays", "plays", "There are no plays. A play is one reason to reach out, with its own angle.", "Add at least one.");
  const codes = new Set<string>();
  for (const p of c.plays) {
    if (codes.has(p.code)) need(`dup_${p.code}`, "plays", `Two plays share the code ${p.code}.`, "Give each play its own code.");
    codes.add(p.code);
    if (p.name.length < 3) need(`name_${p.code}`, "plays", `Play ${p.code} has no name.`, "Name it.");
    if (p.pitch.length < 15) need(`pitch_${p.code}`, "plays", `${p.name || p.code} has no pitch.`, "One or two sentences on what we offer on this play.");
    if (!p.outcome.trim()) want(`outcome_${p.code}`, "plays", `${p.name || p.code} does not say what the buyer gains.`, "Add the outcome in plain words.");
    if (!p.proof.length) want(`proof_${p.code}`, "plays", `${p.name || p.code} has no proof points. Drafts will make no claims.`, "Add facts we can back up.");
    if (!p.personas.length) want(`personas_${p.code}`, "plays", `${p.name || p.code} does not say who to write to.`, "Add the titles.");
    if (!p.avoid.length) want(`avoid_${p.code}`, "plays", `${p.name || p.code} has no never-say list.`, "Add what to avoid.");
  }
  const triggers = c.signals.filter((s) => !s.fact);
  if (!triggers.length) need("signals", "signals", "There are no signals. Signals decide who is hot and when to start.", "Add the events that mean an account is ready to hear from us.");
  const known = new Set<string>();
  for (const s of c.signals) {
    if (known.has(s.id)) need(`sigdup_${s.id}`, "signals", `Two signals share the ID ${s.id}.`, "Give each its own ID.");
    known.add(s.id);
    const missing = s.feeds.filter((f) => !codes.has(f));
    if (missing.length) need(`feeds_${s.id}`, "signals", `${s.id} feeds ${missing.join(", ")}, which is not a play.`, "Point it at a play that exists.");
    if (s.name.length < 3) need(`signame_${s.id}`, "signals", `Signal ${s.id} has no name.`, "Name it.");
    if (!s.find.trim() && !s.fact) want(`find_${s.id}`, "signals", `${s.id} does not say where to find it.`, "Say where a researcher looks.");
  }
  for (const p of c.plays) {
    const mine = triggers.filter((s) => s.feeds.includes(p.code));
    if (!mine.length) need(`nosig_${p.code}`, "signals", `${p.name || p.code} has no signal feeding it, so it can never be chosen.`, "Add at least one signal for it.");
    else if (!mine.some((s) => s.kind === "Direct")) want(`direct_${p.code}`, "signals", `${p.name || p.code} has no Direct signal. Only context.`, "Add a signal that points straight at this need.");
    else if (mine.length < 3) want(`few_${p.code}`, "signals", `${p.name || p.code} has only ${mine.length} signal${mine.length === 1 ? "" : "s"}. Two different ones are needed to reach Hot.`, "Add more events researchers can find.");
  }
  if (c.agingDays <= c.freshDays) need("days", "levels", "The aging window must be longer than the fresh window.", "For example 90 and 180 days.");
  return g;
}
export const blocking = (g: Gap[]) => g.filter((x) => x.level === "required");

/** What Claude reads for this program: the structured plays, signals and outcome, as text. */
export function configSection(c: ProgramConfig): string {
  const L: string[] = ["## Program configuration (approved)", "", `Goal: ${c.goal}`, `Win: ${c.winLabel}`, `Who we write to: ${c.audience.who}`];
  if (c.audience.disqualifiers) L.push(`Rule out: ${c.audience.disqualifiers}`);
  for (const p of c.plays) {
    L.push("", `### Play ${p.code}: ${p.name}`, `Pitch: ${p.pitch}`);
    if (p.outcome) L.push(`Buyer outcome: ${p.outcome}`);
    if (p.personas.length) L.push(`Write to: ${p.personas.join(", ")}`);
    if (p.proof.length) L.push("Proof you may use (nothing else):", ...p.proof.map((x) => `- ${x}`));
    if (p.avoid.length) L.push("Never say:", ...p.avoid.map((x) => `- ${x}`));
    const s = c.signals.filter((x) => !x.fact && x.feeds.includes(p.code));
    if (s.length) L.push("Signals that trigger it:", ...s.map((x) => `- ${x.id} ${x.name} (${x.kind})`));
  }
  return L.join("\n");
}

/* ---------- Claude's suggestion, merged without overwriting what the owner wrote ---------- */

const CODE = /^[A-Z][A-Z0-9]{0,5}$/;
const SID = /^[A-Z][A-Z0-9]{0,5}\.[A-Z0-9]{1,6}$/;
const cut = (s: string | undefined, n: number) => (s ?? "").replace(/\s*[—–]\s*/g, ", ").trim().slice(0, n);
const lines = (xs: string[] | undefined, n: number, w: number) => [...new Set((xs ?? []).map((x) => cut(x, w)).filter(Boolean))].slice(0, n);

type DraftPlay = { code: string; name: string; short: string; pitch: string; outcome: string; proof: string[]; personas: string[]; avoid: string[]; suggested?: boolean };
type DraftSignal = { id: string; name: string; find: string; kind: "Direct" | "Context"; feeds: string[]; fact: boolean; suggested?: boolean };
export type SuggestionIn = { goal: string; win_label: string; audience: string; disqualifiers: string; plays: DraftPlay[]; signals: DraftSignal[]; assumptions: string[]; questions: string[] };

/**
 * Cleans Claude's draft, then fills only the blanks in the owner's config: anything already written stays as written,
 * plays and signals are matched by code and ID. Returns what was added, so the screen can mark it "check this".
 * Pure.
 */
export function mergeSuggestion(current: ProgramConfig | null, s: SuggestionIn): { config: ProgramConfig; added: string[]; assumptions: string[]; questions: string[] } {
  const base = current ?? emptyConfig();
  const added: string[] = [];
  const fill = (cur: string, next: string, label: string) => { if (cur.trim() || !next.trim()) return cur; added.push(label); return next; };
  const out: ProgramConfig = {
    ...base,
    goal: fill(base.goal, cut(s.goal, 300), "outcome"),
    winLabel: fill(base.winLabel, cut(s.win_label, 60), "win label"),
    audience: { who: fill(base.audience.who, cut(s.audience, 600), "who we write to"), disqualifiers: fill(base.audience.disqualifiers, cut(s.disqualifiers, 600), "disqualifiers") },
    plays: base.plays.map((p) => ({ ...p })),
    signals: base.signals.map((x) => ({ ...x })),
  };
  const codeOf = new Map<string, string>();
  const taken = new Set(out.plays.map((p) => p.code));
  for (const p of s.plays ?? []) {
    let code = cut(p.code, 6).toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (!CODE.test(code)) code = "";
    const mine = out.plays.find((x) => x.code === code);
    if (mine) {
      codeOf.set(p.code, mine.code);
      const before = JSON.stringify(mine);
      mine.name ||= cut(p.name, 80); mine.short ||= cut(p.short, 30); mine.pitch ||= cut(p.pitch, 600); mine.outcome ||= cut(p.outcome, 300);
      if (!mine.proof.length) mine.proof = lines(p.proof, 12, 300);
      if (!mine.personas.length) mine.personas = lines(p.personas, 10, 80);
      if (!mine.avoid.length) mine.avoid = lines(p.avoid, 12, 200);
      if (JSON.stringify(mine) !== before) added.push(`${mine.name || mine.code}: details`);
      continue;
    }
    if (out.plays.length >= 8) continue;
    if (!code || taken.has(code)) { let i = 1; while (taken.has(`P${i}`)) i++; code = `P${i}`; }
    taken.add(code); codeOf.set(p.code, code);
    out.plays.push({ code, name: cut(p.name, 80), short: cut(p.short, 30) || cut(p.name, 30), pitch: cut(p.pitch, 600), outcome: cut(p.outcome, 300), proof: lines(p.proof, 12, 300), personas: lines(p.personas, 10, 80), avoid: lines(p.avoid, 12, 200) });
    added.push(`play: ${cut(p.name, 80)}`);
  }
  const ids = new Set(out.signals.map((x) => x.id));
  for (const g of s.signals ?? []) {
    if (out.signals.length >= 60) break;
    const feeds = [...new Set((g.feeds ?? []).map((f) => codeOf.get(f) ?? f.toUpperCase()).filter((f) => taken.has(f)))];
    if (!feeds.length) continue;
    let id = cut(g.id, 14).toUpperCase().replace(/\s+/g, "");
    if (!SID.test(id) || ids.has(id)) { let n = 1; while (ids.has(`${feeds[0]}.S${n}`)) n++; id = `${feeds[0]}.S${n}`; }
    ids.add(id);
    out.signals.push({ id, name: cut(g.name, 100), find: cut(g.find, 300), kind: g.kind === "Direct" ? "Direct" : "Context", feeds: feeds.slice(0, 6), fact: !!g.fact });
    added.push(`signal: ${cut(g.name, 60)}`);
  }
  return { config: out, added, assumptions: lines(s.assumptions, 20, 240), questions: lines(s.questions, 12, 240) };
}
