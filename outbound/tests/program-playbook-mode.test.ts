import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDb, type Row } from "./helpers/fake-db";
import type { SessionUser } from "@/lib/auth/session";

const slack = vi.hoisted(() => ({ postMessage: vi.fn() }));
vi.mock("@/lib/slack/client", () => ({ postMessage: slack.postMessage, slackConfigured: () => true }));
vi.mock("@/lib/activity/log", () => ({ logActivity: vi.fn(async () => undefined) }));
vi.mock("@/lib/data/today", () => ({ loadToday: vi.fn() }));
vi.mock("@/lib/calendar/context", () => ({ loadCalendarContext: vi.fn() }));

const ctx = vi.hoisted(() => ({ loadPlanningContext: vi.fn() }));
vi.mock("@/lib/campaigns/context", async (orig) => ({ ...(await orig<object>()), loadPlanningContext: ctx.loadPlanningContext }));
vi.mock("@/lib/claude/client", () => ({ callClaude: vi.fn(), requestParams: vi.fn(), anthropic: vi.fn(), costUsd: vi.fn() }));
import { prepareGenerate } from "@/lib/campaigns/generate";
import { GOOD } from "./helpers/own-config";
import { saveConfig } from "@/lib/programs/playbook";
import { canDraft, OWN_PLAYBOOK_NOTE } from "@/lib/programs/playbook-mode";
import { actOnPlaybook, createPlaybook, draftingAllowed, undraftableProgramIds } from "@/lib/programs/playbook";
import { createProgram, setPlaybookMode } from "@/lib/programs/service";
import { queueOvernightDrafts } from "@/lib/playbook/overnight";
import { campaignSystem } from "@/lib/claude/system-prompt";
import { playbookSection } from "@/lib/programs/playbook-rules";

const user = (id: string, role: string, name = id) => ({ id, role, name, email: `${id}@x.co` }) as unknown as SessionUser;
const ana = user("ana", "manager", "Ana");
const ben = user("ben", "manager", "Ben");
const rep = user("rep", "member");
const BODY = "Contract manager program. We sell to General Counsel and Legal Ops at manufacturers. Plays: contract intake and renewal tracking. Never promise savings.";

const world = () => ({
  programs: [
    { id: "g1", name: "Coupa signals", playbook_mode: "standard", deleted_at: null, is_default: true },
    { id: "g2", name: "Contract managers", playbook_mode: "own", deleted_at: null },
  ] as Row[],
  program_playbooks: [] as Row[],
  accounts: [
    { id: "a1", program_id: "g1", tier: "A", play_level: "hot", owner_id: "ana", deleted_at: null, archived: false, do_not_contact: false },
    { id: "a2", program_id: "g2", tier: "A", play_level: "hot", owner_id: "ana", deleted_at: null, archived: false, do_not_contact: false },
  ] as Row[],
  campaigns: [] as Row[],
  claude_calls: [] as Row[],
  contacts: [{ id: "p1", account_id: "a1", deleted_at: null, sheet_deleted_at: null, exclude: false, do_not_contact: false }, { id: "p2", account_id: "a2", deleted_at: null, sheet_deleted_at: null, exclude: false, do_not_contact: false }] as Row[],
  app_settings: [{ id: true, slack_channel_id: null, slack_post_times: {}, slack_posts_enabled: {} }],
  users: [{ id: "ana", name: "Ana" }, { id: "ben", name: "Ben" }] as Row[],
  slack_posts: [] as Row[],
});
beforeEach(() => vi.clearAllMocks());

describe("the rule", () => {
  it("blocks drafting only for a program on its own playbook with none approved", () => {
    expect(canDraft("own", false, "Contract managers")).toMatchObject({ ok: false });
    expect((canDraft("own", false, "Contract managers") as { message: string }).message).toContain("Contract managers");
    expect(canDraft("own", true, "X")).toEqual({ ok: true });
    expect(canDraft("standard", false, "X")).toEqual({ ok: true });
  });
});

describe("creating a program", () => {
  it("requires the choice", async () => {
    await expect(createProgram(fakeDb(world()), ana, { name: "New one", playbookMode: undefined as never })).rejects.toThrow(/Choose which playbook/);
  });
  it("on the Coupa playbook makes no playbook", async () => {
    const w = world();
    const r = await createProgram(fakeDb(w), ana, { name: "Pricing", playbookMode: "standard" });
    expect(w.programs.find((p) => p.id === r.id)).toMatchObject({ playbook_mode: "standard" });
    expect(w.program_playbooks).toHaveLength(0);
  });
  it("on its own playbook saves the upload as a draft, needs plays and signals before approval, and cannot draft until approved", async () => {
    const w = world(); const db = fakeDb(w);
    const r = await createProgram(db, ana, { name: "Legal ops", playbookMode: "own", playbook: { title: "Legal ops playbook", body: BODY, source: "uploaded", sourceName: "playbook.docx", submit: true } });
    expect(r.submitted).toBe(false);
    expect(w.program_playbooks[0]).toMatchObject({ program_id: r.id, status: "draft", source: "uploaded", source_name: "playbook.docx" });
    w.accounts.push({ id: "a3", program_id: r.id });
    await expect(actOnPlaybook(db, ana, r.id, r.playbookId!, "submit")).rejects.toThrow(/Not ready yet/);
    await saveConfig(db, ana, r.id, r.playbookId!, GOOD);
    await actOnPlaybook(db, ana, r.id, r.playbookId!, "submit");
    expect((await draftingAllowed(db, "a3")).verdict.ok).toBe(false);
    await actOnPlaybook(db, ben, r.id, r.playbookId!, "approve");
    expect((await draftingAllowed(db, "a3")).verdict.ok).toBe(true);
  });
  it("can be created with no playbook yet, which leaves it unable to draft", async () => {
    const w = world(); const db = fakeDb(w);
    const r = await createProgram(db, ana, { name: "Later", playbookMode: "own" });
    expect(r.playbookId).toBeNull();
    w.accounts.push({ id: "a4", program_id: r.id });
    expect((await draftingAllowed(db, "a4")).verdict).toMatchObject({ ok: false });
  });
  it("a bad upload creates nothing at all", async () => {
    const w = world(); const before = w.programs.length;
    await expect(createProgram(fakeDb(w), ana, { name: "Bad", playbookMode: "own", playbook: { title: "x", body: "too short", submit: true } })).rejects.toThrow(/Too short/);
    expect(w.programs).toHaveLength(before);
  });
  it("members cannot create programs", async () => {
    await expect(createProgram(fakeDb(world()), rep, { name: "Nope", playbookMode: "standard" })).rejects.toMatchObject({ status: 403 });
  });
});

describe("drafting", () => {
  it("is unchanged for the Coupa program and for accounts with no program", async () => {
    const w = world(); w.accounts.push({ id: "a9", program_id: null });
    const db = fakeDb(w);
    expect(await draftingAllowed(db, "a1")).toMatchObject({ mode: "standard", verdict: { ok: true } });
    expect(await draftingAllowed(db, "a9")).toMatchObject({ mode: "standard", verdict: { ok: true } });
  });
  it("is refused for an own-playbook program with none approved, and allowed with its section once approved", async () => {
    const w = world(); const db = fakeDb(w);
    expect(await draftingAllowed(db, "a2")).toMatchObject({ mode: "own", section: null, verdict: { ok: false } });
    const v = (await createPlaybook(db, ana, "g2", { title: "CM", body: BODY, source: "written" })).version;
    await saveConfig(db, ana, "g2", v.id, GOOD);
    await actOnPlaybook(db, ana, "g2", v.id, "submit"); await actOnPlaybook(db, ben, "g2", v.id, "approve");
    const c = await draftingAllowed(db, "a2");
    expect(c.verdict.ok).toBe(true);
    expect(c.section).toContain(BODY);
  });
  it("treats a database without the new column as the Coupa playbook", async () => {
    const w = world(); const real = fakeDb(w) as unknown as { from: (t: string) => { select: (c: string) => unknown } };
    const old = { from: (t: string) => ({ ...(real.from(t) as object), select: (cols: string) => (t === "programs" && cols.includes("playbook_mode") ? { eq: () => ({ maybeSingle: async () => ({ data: null, error: { message: "column playbook_mode does not exist" } }) }) } : t === "programs" ? { eq: () => ({ maybeSingle: async () => ({ data: { name: "Contract managers" }, error: null }) }) } : real.from(t).select(cols)) }) } as never;
    expect(await draftingAllowed(old, "a2")).toMatchObject({ mode: "standard", verdict: { ok: true } });
  });
  it("lists programs that cannot draft, and the overnight queue leaves them out", async () => {
    const w = world(); const db = fakeDb(w);
    expect([...await undraftableProgramIds(db)]).toEqual(["g2"]);
    expect(await queueOvernightDrafts(db, "ab")).toBe(1);
    expect(w.claude_calls.map((c) => c.account_id)).toEqual(["a1"]);
  });
  it("switching the mode is logged and takes effect at once", async () => {
    const w = world(); const db = fakeDb(w);
    await setPlaybookMode(db, ana, "g1", "own");
    expect(w.programs[0].playbook_mode).toBe("own");
    expect((await draftingAllowed(db, "a1")).verdict.ok).toBe(false);
    await expect(setPlaybookMode(db, rep, "g1", "standard")).rejects.toMatchObject({ status: 403 });
  });
});

describe("generate refuses before spending anything", () => {
  it("a program on its own playbook with none approved never reaches Claude", async () => {
    ctx.loadPlanningContext.mockResolvedValue({ skill: { text: "SKILL" } });
    const w = world();
    Object.assign(w, { accounts: [{ id: "a2", program_id: "g2", name: "Acme", archived: false, do_not_contact: false, owner_id: "ana", tier: "A" }] });
    const r = await prepareGenerate(fakeDb(w), { accountId: "a2" });
    expect(r).toMatchObject({ ok: false, retryable: false });
    expect((r as { error: string }).error).toContain("uses its own playbook and none is approved");
  });
});

describe("what Claude reads", () => {
  const section = playbookSection({ programName: "Contract managers", versionNo: 1, title: "CM", body: BODY });
  it("on its own playbook gets no Coupa plays, only the note and its own brief", () => {
    const sys = campaignSystem("SKILL", null, "standard", section, true);
    expect(sys).toContain(OWN_PLAYBOOK_NOTE);
    expect(sys).toContain(BODY);
    expect(sys).not.toContain("PLAYBOOK: Contract review and redlining");
    expect(sys).not.toContain("How to use the playbook");
    expect(campaignSystem("SKILL", "A1", "standard", section, true)).not.toContain("PLAYBOOK: Contract review and redlining");
  });
  it("the Coupa program is byte for byte what it was", () => {
    expect(campaignSystem("SKILL", "A1", "standard", null, false)).toBe(campaignSystem("SKILL", "A1"));
    expect(campaignSystem("SKILL", "A1")).toContain("PLAYBOOK: Contract review and redlining");
  });
});
