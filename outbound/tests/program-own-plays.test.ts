import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDb, type Row } from "./helpers/fake-db";
import { GOOD } from "./helpers/own-config";
import type { SessionUser } from "@/lib/auth/session";

const claude = vi.hoisted(() => ({ callClaude: vi.fn() }));
vi.mock("@/lib/claude/call", () => ({ callClaude: claude.callClaude }));
vi.mock("@/lib/claude/client", () => ({ callClaude: vi.fn(), requestParams: vi.fn(), anthropic: vi.fn(), costUsd: vi.fn() }));
vi.mock("@/lib/claude/budget", () => ({ assertBudget: vi.fn(async () => ({})) }));
vi.mock("@/lib/campaigns/context", async (orig) => ({ ...(await orig<object>()), loadPlanningContext: vi.fn(async () => ({ settings: { default_model: "m" } })) }));
vi.mock("@/lib/activity/log", () => ({ logActivity: vi.fn(async () => undefined) }));
vi.mock("@/lib/slack/posts", () => ({ postPlaybookSubmitted: vi.fn() }));
vi.mock("@/lib/calendar/context", () => ({ loadCalendarContext: vi.fn(async () => ({ holidays: new Set(), overrides: new Map() })) }));
vi.mock("@/lib/calendar/working-calendar", () => ({ nextValidDate: (d: string) => d }));

import { assessConfig, blocking, catalogFromConfig, emptyConfig, mergeSuggestion, readConfig, configSection, COUPA_CATALOG } from "@/lib/playbook/program-catalog";
import { evaluatePlay } from "@/lib/playbook/gate";
import { parseSignals } from "@/lib/playbook/signals";
import { playForAccount } from "@/lib/playbook/payload";
import { actOnPlaybook, clonePlaybook, createPlaybook, draftingAllowed, saveConfig, playbookContextForAccount } from "@/lib/programs/playbook";
import { suggestConfig } from "@/lib/programs/config-ai";
import { playPayload } from "@/lib/playbook/payload";
import { refreshPlays } from "@/lib/playbook/service";

const user = (id: string, role = "manager") => ({ id, role, name: id, email: `${id}@x.co` }) as unknown as SessionUser;
const ana = user("ana"), ben = user("ben");
const BODY = "Contract manager program. We sell to contract managers at manufacturers. Plays: intake and renewals. Never promise savings.";
const TODAY = "2027-03-01" as never;
const cat = catalogFromConfig(GOOD);

describe("completeness", () => {
  it("a complete config has no blocking gaps", () => expect(blocking(assessConfig(GOOD))).toEqual([]));
  it("nothing configured blocks, and says why", () => {
    expect(blocking(assessConfig(null))).toHaveLength(1);
    const ids = blocking(assessConfig(emptyConfig())).map((g) => g.id);
    expect(ids).toEqual(expect.arrayContaining(["goal", "winLabel", "audience", "plays", "signals"]));
  });
  it("catches a play nothing feeds, a signal feeding a missing play, duplicates and bad windows", () => {
    const c = structuredClone(GOOD);
    c.plays.push({ code: "P3", name: "Lonely", short: "Lonely", pitch: "A play with no signals at all.", outcome: "", proof: [], personas: [], avoid: [] });
    c.signals.push({ id: "P9.S1", name: "Orphan", find: "", kind: "Direct", feeds: ["P9"], fact: false });
    c.signals.push({ ...c.signals[0] });
    c.agingDays = 30;
    const ids = blocking(assessConfig(c)).map((g) => g.id);
    expect(ids).toEqual(expect.arrayContaining(["nosig_P3", "feeds_P9.S1", "sigdup_P1.S1", "days"]));
  });
  it("recommended gaps do not block", () => {
    const c = structuredClone(GOOD); c.plays[0].proof = []; c.audience.disqualifiers = "";
    const g = assessConfig(c);
    expect(blocking(g)).toEqual([]);
    expect(g.filter((x) => x.level === "recommended").map((x) => x.id)).toEqual(expect.arrayContaining(["proof_P1", "disqualifiers"]));
  });
  it("an unreadable saved config reads as none", () => { expect(readConfig({ nope: 1 })).toBeNull(); expect(readConfig(null)).toBeNull(); expect(readConfig(GOOD)).not.toBeNull(); });
});

describe("the gate on a program's own plays", () => {
  const sheet = (...l: string[]) => l.join("\n");
  it("reads this program's signal IDs, longest first, and ignores Coupa IDs", () => {
    const s = parseSignals(sheet("P1.S10 | 2027-02-20 | Legal reorg | https://x.co | Confirmed", "P1.S1 | 2027-02-21 | Hiring | | Likely", "A1.S1 | 2027-02-21 | Coupa thing | |"), cat.idRe);
    expect(s.map((x) => x.id)).toEqual(["P1.S10", "P1.S1", "UNTAGGED"]); // a Coupa ID is just untagged text here, and never counts
  });
  it("two fresh signals make it super hot and pick the play with the direct signal", () => {
    const r = evaluatePlay({ signals: parseSignals(sheet("P1.S1 | 2027-02-20 | Hiring a contract manager", "P2.S1 | 2027-02-25 | Renewal dispute"), cat.idRe), today: TODAY, catalog: cat });
    expect(r.level).toBe("super_hot");
    expect(r.play).toBe("P1");
    expect(r.counts.P2.distinct).toBe(1);
    expect(r.reasons.join(" ")).toContain("Intake");
  });
  it("uses the program's own windows", () => {
    const sigs = parseSignals("P1.S1 | 2027-01-10 | Hiring", cat.idRe); // 50 days old
    expect(evaluatePlay({ signals: sigs, today: TODAY, catalog: cat, freshDays: 60, agingDays: 120 }).level).toBe("warm");
    expect(evaluatePlay({ signals: sigs, today: TODAY, catalog: cat, freshDays: 30, agingDays: 120 }).level).toBe("nurture");
  });
  it("fit facts and unlisted IDs never count", () => {
    const r = evaluatePlay({ signals: parseSignals(sheet("P2.S2 | 2027-02-25 | 4,000 employees", "NEW | 2027-02-25 | something"), cat.idRe), today: TODAY, catalog: cat });
    expect(r.level).toBe("nurture");
    expect(r.facts).toHaveLength(1);
  });
  it("the Coupa gate is unchanged and does not understand this program's IDs", () => {
    const coupa = playForAccount({ signals: "A1.S1 | 2027-02-20 | x\nA2.S1 | 2027-02-25 | y", outreach_angle: null }, TODAY);
    expect(coupa.level).toBe("super_hot");
    expect(coupa.play).toBe("A1");
    expect(playForAccount({ signals: "P1.S1 | 2027-02-20 | x", outreach_angle: null }, TODAY).level).toBe("nurture");
    expect(COUPA_CATALOG.codes).toEqual(["A1", "A2", "A3"]);
  });
  it("the owner's note breaks a tie using the play's own name", () => {
    const sigs = parseSignals(sheet("P1.S2 | 2027-02-20 | New GC"), cat.idRe);
    expect(evaluatePlay({ signals: sigs, today: TODAY, catalog: cat, angleNote: "lead with renewals" }).play).toBe("P2");
  });
  it("what Claude is told names this program's play, not a Coupa one", () => {
    const r = evaluatePlay({ signals: parseSignals("P1.S1 | 2027-02-20 | Hiring\nP2.S1 | 2027-02-25 | Dispute", cat.idRe), today: TODAY, catalog: cat });
    const pp = playPayload(r, cat);
    expect(pp.play).toMatchObject({ code: "P1", name: "Contract intake", job: "contract_intake", level: "super_hot" });
    expect(pp.signals.find((x) => x.id === "P1.S1")).toMatchObject({ name: "Hiring a contract manager", type: "Direct", counts: true });
  });
  it("configSection tells Claude the plays, proof and what never to say", () => {
    const t = configSection(GOOD);
    expect(t).toContain("Play P1: Contract intake");
    expect(t).toContain("Cut intake time in half at a pilot customer");
    expect(t).toContain("guaranteed savings");
    expect(t).not.toContain("Employee count");
  });
});

describe("merging Claude's suggestion", () => {
  const sug = { goal: "Meeting booked", win_label: "Meeting booked", audience: "Legal ops", disqualifiers: "Tiny companies", assumptions: ["Assumed manufacturers"], questions: ["Any customer names?"],
    plays: [{ code: "P1", name: "Claude's name for it", short: "X", pitch: "Claude pitch", outcome: "Claude outcome", proof: ["Invented stat"], personas: ["VP"], avoid: [] }, { code: "P3", name: "Obligations", short: "Obligations", pitch: "Track obligations after signing.", outcome: "", proof: [], personas: [], avoid: [], suggested: true }],
    signals: [{ id: "P3.S1", name: "Audit finding", find: "News", kind: "Direct" as const, feeds: ["P3"], fact: false }, { id: "P1.S1", name: "Duplicate id", find: "", kind: "Context" as const, feeds: ["P1"], fact: false }, { id: "Z.S1", name: "Feeds nothing", find: "", kind: "Direct" as const, feeds: ["P7"], fact: false }] };
  it("never overwrites what the owner wrote", () => {
    const m = mergeSuggestion(GOOD, sug);
    expect(m.config.goal).toBe(GOOD.goal);
    expect(m.config.plays[0].name).toBe("Contract intake");
    expect(m.config.plays[0].proof).toEqual(GOOD.plays[0].proof);
  });
  it("adds new plays and signals, renumbers a clashing ID, drops a signal for a missing play", () => {
    const m = mergeSuggestion(GOOD, sug);
    expect(m.config.plays.map((p) => p.code)).toEqual(["P1", "P2", "P3"]);
    const added = m.config.signals.filter((s) => !GOOD.signals.some((g) => g.id === s.id));
    expect(added.map((s) => s.feeds[0]).sort()).toEqual(["P1", "P3"]);
    expect(new Set(m.config.signals.map((s) => s.id)).size).toBe(m.config.signals.length);
    expect(m.config.signals.some((s) => s.name === "Feeds nothing")).toBe(false);
    expect(m.assumptions).toEqual(["Assumed manufacturers"]);
    expect(m.questions).toEqual(["Any customer names?"]);
  });
  it("fills an empty config completely and reports what it added", () => {
    const m = mergeSuggestion(null, sug);
    expect(m.config.goal).toBe("Meeting booked");
    expect(m.added).toEqual(expect.arrayContaining(["outcome", "play: Claude's name for it"]));
    expect(m.config.plays[0].proof).toEqual(["Invented stat"]); // the screen marks suggestions; the prompt forbids invention
  });
  it("strips em dashes", () => {
    const m = mergeSuggestion(null, { ...sug, goal: "A win — a meeting" });
    expect(m.config.goal).toBe("A win, a meeting");
  });
});

const world = () => ({
  programs: [{ id: "g2", name: "Contract managers", playbook_mode: "own", deleted_at: null }, { id: "g1", name: "Coupa signals", playbook_mode: "standard", deleted_at: null }] as Row[],
  program_playbooks: [] as Row[],
  accounts: [
    { id: "a2", program_id: "g2", name: "Acme", owner_id: "ana", deleted_at: null, archived: false, do_not_contact: false, signals: "P1.S1 | 2027-02-25 | Hiring a contract manager\nP2.S1 | 2027-02-26 | Renewal dispute", vendor_signals: null, outreach_angle: null, icp_verdict: null, play_level: null, start_by: null },
    { id: "a1", program_id: "g1", name: "Coupa Co", owner_id: "ana", deleted_at: null, archived: false, do_not_contact: false, signals: "A1.S1 | 2027-02-25 | Hiring contract manager", vendor_signals: null, outreach_angle: null, icp_verdict: null, play_level: null, start_by: null },
  ] as Row[],
  contacts: [] as Row[], account_signals: [] as Row[], account_rollup: [] as Row[], notifications: [] as Row[], claude_calls: [] as Row[],
  users: [{ id: "ana", name: "Ana" }] as Row[],
});
async function approved(w: ReturnType<typeof world>) {
  const db = fakeDb(w);
  const v = (await createPlaybook(db, ana, "g2", { title: "CM", body: BODY, source: "written" })).version;
  await saveConfig(db, ana, "g2", v.id, GOOD);
  await actOnPlaybook(db, ana, "g2", v.id, "submit"); await actOnPlaybook(db, ben, "g2", v.id, "approve");
  return { db, v };
}
beforeEach(() => vi.clearAllMocks());

describe("approval needs a complete configuration", () => {
  it("blocks submit and approve until the gaps are filled, and names them", async () => {
    const w = world(); const db = fakeDb(w);
    const v = (await createPlaybook(db, ana, "g2", { title: "CM", body: BODY, source: "written" })).version;
    await expect(actOnPlaybook(db, ana, "g2", v.id, "submit")).rejects.toThrow(/No plays or signals/);
    await saveConfig(db, ana, "g2", v.id, { ...GOOD, goal: "", plays: [] });
    await expect(actOnPlaybook(db, ana, "g2", v.id, "submit")).rejects.toThrow(/missing/);
    await saveConfig(db, ana, "g2", v.id, GOOD);
    await expect(actOnPlaybook(db, ana, "g2", v.id, "submit")).resolves.toMatchObject({ status: "pending" });
  });
  it("a program on the Coupa playbook is not asked for plays", async () => {
    const w = world(); const db = fakeDb(w);
    const v = (await createPlaybook(db, ana, "g1", { title: "Extra", body: BODY, source: "written" })).version;
    await expect(actOnPlaybook(db, ana, "g1", v.id, "submit")).resolves.toMatchObject({ status: "pending" });
  });
  it("rejects a malformed config and refuses edits once it is live", async () => {
    const { db, v } = await approved(world());
    await expect(saveConfig(db, ana, "g2", v.id, GOOD)).rejects.toMatchObject({ status: 409 });
    const w = world(); const d2 = fakeDb(w);
    const v2 = (await createPlaybook(d2, ana, "g2", { title: "CM", body: BODY, source: "written" })).version;
    await expect(saveConfig(d2, ana, "g2", v2.id, { goal: 5 })).rejects.toThrow();
    await expect(saveConfig(d2, user("rep", "member"), "g2", v2.id, GOOD)).rejects.toMatchObject({ status: 403 });
  });
  it("a new version cloned from the live one keeps the plays and signals", async () => {
    const w = world(); const { db } = await approved(w);
    const copy = await clonePlaybook(db, ana, "g2", "g2");
    expect(readConfig(w.program_playbooks.find((r) => r.id === copy.version.id)!.config)?.plays).toHaveLength(2);
  });
  it("the approved config reaches Claude and the gate; a legacy approval without one still works", async () => {
    const w = world(); const { db } = await approved(w);
    const c = await playbookContextForAccount(db, "a2");
    expect(c.config?.plays).toHaveLength(2);
    expect(c.section).toContain("Play P1: Contract intake");
    expect((await draftingAllowed(db, "a2")).verdict.ok).toBe(true);
    const w2 = world();
    w2.program_playbooks.push({ id: "old", program_id: "g2", version_no: 1, title: "Old", body: BODY, status: "approved", source: "written" });
    const legacy = await playbookContextForAccount(fakeDb(w2), "a2");
    expect(legacy.config).toBeNull();
    expect((await draftingAllowed(fakeDb(w2), "a2")).verdict.ok).toBe(true);
  });
});

describe("nightly refresh", () => {
  it("rates an own-playbook account on its own plays, labels the play, skips Coupa fit, and leaves Coupa accounts alone", async () => {
    const w = world(); const { db } = await approved(w);
    const t = await refreshPlays(db, { today: "2027-03-01" as never });
    expect(t.accounts).toBe(2);
    const a2 = w.accounts.find((a) => a.id === "a2")!, a1 = w.accounts.find((a) => a.id === "a1")!;
    expect(a2).toMatchObject({ play: "P1", play_level: "super_hot", play_label: "Intake", fit_level: null });
    expect(a1).toMatchObject({ play: "A1", play_level: "warm" });
    expect(a1.play_label).toBeUndefined();
    expect(w.account_signals.filter((s) => s.account_id === "a2").map((s) => s.signal_id).sort()).toEqual(["P1.S1", "P2.S1"]);
  });
  it("before a playbook is approved nothing is rated and it says why", async () => {
    const w = world(); const db = fakeDb(w);
    await refreshPlays(db, { today: "2027-03-01" as never });
    const a2 = w.accounts.find((a) => a.id === "a2")!;
    expect(a2.play).toBeNull();
    expect(a2.play_level).toBe("nurture");
    expect(String((a2.play_reasons as string[])[0])).toContain("no approved plays");
  });
});

describe("Build from my playbook", () => {
  const ok = (d: object) => ({ ok: true, data: d, model: "m", usage: { input: 1, output: 1, costUsd: 0.05 }, attempts: 1, rawText: "" });
  const draft = { goal: "Meeting", win_label: "Meeting booked", audience: "Legal ops", disqualifiers: "Tiny", plays: [{ code: "P1", name: "Intake", short: "Intake", pitch: "Track requests in one place.", outcome: "x", proof: [], personas: ["CM"], avoid: [] }], signals: [{ id: "P1.S1", name: "Hiring", find: "Jobs", kind: "Direct", feeds: ["P1"], fact: false }], assumptions: ["a"], questions: ["q"] };
  it("sends the playbook as quoted data plus the gaps, saves nothing, and returns the merged proposal", async () => {
    const w = world(); const db = fakeDb(w);
    const v = (await createPlaybook(db, ana, "g2", { title: "CM", body: BODY, source: "written" })).version;
    claude.callClaude.mockResolvedValue(ok(draft));
    const r = await suggestConfig(db, ana, "g2", v.id, null);
    const sent = claude.callClaude.mock.calls[0][0];
    expect(sent.kind).toBe("playbook_config");
    expect(JSON.stringify(sent.payload)).toContain("Never promise savings");
    expect(sent.payload.gaps.length).toBeGreaterThan(0);
    expect(r.config.plays[0].name).toBe("Intake");
    expect(r.gaps.some((g) => g.level === "required")).toBe(true); // proof etc. still to do
    expect(w.program_playbooks[0].config ?? null).toBeNull();
  });
  it("a failed call is reported, not swallowed", async () => {
    const w = world(); const db = fakeDb(w);
    const v = (await createPlaybook(db, ana, "g2", { title: "CM", body: BODY, source: "written" })).version;
    claude.callClaude.mockResolvedValue({ ok: false, reason: "api_error", message: "overloaded", model: "m", usage: null, attempts: 2, rawText: null });
    await expect(suggestConfig(db, ana, "g2", v.id, null)).rejects.toMatchObject({ status: 502 });
  });
  it("members cannot use it, and a live version cannot be re-suggested", async () => {
    const { db, v } = await approved(world());
    await expect(suggestConfig(db, user("rep", "member"), "g2", v.id, null)).rejects.toMatchObject({ status: 403 });
    await expect(suggestConfig(db, ana, "g2", v.id, null)).rejects.toMatchObject({ status: 409 });
  });
});
