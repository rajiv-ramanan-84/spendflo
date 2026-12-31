import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDb, type Row } from "./helpers/fake-db";
import type { SessionUser } from "@/lib/auth/session";

const usage = vi.hoisted(() => ({ inboxesForUser: vi.fn() }));
vi.mock("@/lib/sending/usage", async (orig) => ({ ...(await orig<object>()), inboxesForUser: usage.inboxesForUser, coreSet: async () => new Set<string>() }));
vi.mock("@/lib/activity/log", () => ({ logActivity: vi.fn(async () => undefined) }));
vi.mock("@/lib/slack/posts", () => ({ postBulkFinished: vi.fn(), postInboxCapped: vi.fn() }));

import { allowedInbox, noInboxMessage, restrictInboxes, ruleFrom } from "@/lib/programs/pool";
import { getProgramPool, saveProgramPool, poolRules } from "@/lib/programs/service";
import { evaluateSend } from "@/lib/sending/guard";
import { loadSendQueue } from "@/lib/sending/app-send";

const mgr = { id: "u9", role: "manager", email: "m@x.co", name: "Mgr" } as unknown as SessionUser;
const rep = { id: "u1", role: "member", email: "r@x.co", name: "Rep" } as unknown as SessionUser;

const inbox = (over: Record<string, unknown>) => ({ key: "own", mailboxId: null, email: "rep@spendflo.com", writesAs: null, core: true, dedicated: false, connected: true, paused: false, pausedReason: null, warming: false, warmingDaysLeft: null, sent: 0, queued: 0, max: 30, warn: 25, left: 30, state: "ok", isDefault: true, ...over });
const OWN = inbox({});
const POOL = inbox({ key: "m1", mailboxId: "m1", email: "pricing@outreach.co", core: false, dedicated: true, isDefault: false });
const OTHER = inbox({ key: "m2", mailboxId: "m2", email: "coupa@outreach.co", core: false, dedicated: true, isDefault: false });

const world = (over: Record<string, Row[]> = {}) => ({
  steps: [{ id: "s1", campaign_id: "c1", contact_id: "p1", assignee_id: "u1", channel: "email", status: "upcoming", due_date: "2026-01-01", subject: "Hi", body: "Hello there", call_script: null, sequence_no: 1, track_id: "t1", send_from_mailbox_id: null, send_state: null, send_after: null, send_error: null, deleted_at: null }] as Row[],
  campaigns: [{ id: "c1", account_id: "a1", status: "active" }],
  contact_tracks: [{ id: "t1", status: "active" }],
  contacts: [{ id: "p1", full_name: "Pat One", title: "VP", email: "pat@acme.com", linkedin_url: null, bounced: false, do_not_contact: false, exclude: false }],
  responses: [] as Row[],
  accounts: [{ id: "a1", name: "Acme", tier: "A", program_id: "g1" }],
  programs: [{ id: "g1", name: "Pricing", status: "active", allow_own_inbox: true, deleted_at: null }],
  program_mailboxes: [{ program_id: "g1", mailbox_id: "m1" }],
  mailboxes: [{ id: "m1", email: "pricing@outreach.co", google_token_status: "ok", paused_at: null }, { id: "m2", email: "coupa@outreach.co", google_token_status: "ok", paused_at: null }],
  users: [{ id: "u1", name: "Rep" }],
  ...over,
});

beforeEach(() => { vi.clearAllMocks(); });

describe("the rule", () => {
  it("lets everything through when the program has no pool", () => {
    expect(ruleFrom({ name: "P" }, [])).toBeNull();
    expect(restrictInboxes([OWN, POOL, OTHER], null)).toHaveLength(3);
  });
  it("limits to the pool, and to own Gmail only when the program allows it", () => {
    const r = ruleFrom({ name: "Pricing", allow_own_inbox: true }, ["m1"])!;
    expect(restrictInboxes([OWN, POOL, OTHER], r).map((i) => i.key)).toEqual(["own", "m1"]);
    const strict = ruleFrom({ name: "Pricing", allow_own_inbox: false }, ["m1"])!;
    expect(restrictInboxes([OWN, POOL, OTHER], strict).map((i) => i.key)).toEqual(["m1"]);
    expect(allowedInbox(strict, OWN)).toBe(false);
    expect(noInboxMessage(strict)).toContain("Pricing sends only from its own pool");
  });
});

describe("saving a pool", () => {
  it("only managers can change it", async () => {
    await expect(saveProgramPool(fakeDb(world()), rep, "g1", { mailboxIds: [], allowOwnInbox: true })).rejects.toMatchObject({ status: 403 });
  });
  it("replaces the pool, records before and after, and an empty list lifts the limit", async () => {
    const w = world();
    const db = fakeDb(w);
    expect(await saveProgramPool(db, mgr, "g1", { mailboxIds: ["00000000-0000-4000-8000-000000000001"], allowOwnInbox: true }).catch((e) => e.message)).toContain("no longer exists");
    w.mailboxes[1].id = "00000000-0000-4000-8000-0000000000a2";
    w.mailboxes[0].id = "00000000-0000-4000-8000-0000000000a1";
    expect(await saveProgramPool(db, mgr, "g1", { mailboxIds: ["00000000-0000-4000-8000-0000000000a2"], allowOwnInbox: false })).toEqual({ saved: true, restricted: true });
    expect(w.program_mailboxes.map((r) => r.mailbox_id)).toEqual(["00000000-0000-4000-8000-0000000000a2"]);
    expect(w.programs[0].allow_own_inbox).toBe(false);
    expect(await saveProgramPool(db, mgr, "g1", { mailboxIds: [], allowOwnInbox: true })).toEqual({ saved: true, restricted: false });
    expect(w.program_mailboxes).toHaveLength(0);
    expect((await getProgramPool(db, "g1")).mailboxIds).toEqual([]);
  });
  it("refuses a pool nobody can send from when own inboxes are off", async () => {
    const w = world({ mailboxes: [{ id: "00000000-0000-4000-8000-0000000000a1", email: "x@o.co", google_token_status: "expired", paused_at: null }] });
    await expect(saveProgramPool(fakeDb(w), mgr, "g1", { mailboxIds: ["00000000-0000-4000-8000-0000000000a1"], allowOwnInbox: false })).rejects.toThrow(/Nothing would be able to send/);
  });
  it("treats a database without the new tables as unrestricted", async () => {
    const db = fakeDb(world());
    const real = db as unknown as { from: (t: string) => unknown };
    const broken = { from: (t: string) => (t === "program_mailboxes" ? { select: () => ({ in: async () => ({ data: null, error: { message: "relation does not exist" } }) }) } : real.from(t)) } as never;
    expect((await poolRules(broken, ["g1"])).get("g1")).toBeNull();
  });
});

describe("sending enforces it", () => {
  const facts = { id: "s1", contactId: "p1", assigneeId: "u1", sendFromMailboxId: null, gmailThreadId: null };
  it("sends from a pool inbox, never one outside it", async () => {
    usage.inboxesForUser.mockResolvedValue({ inboxes: [OWN, POOL, OTHER], cfg: { protectCore: "off", perAddressMax: 30, warnAt: 25 }, day: "2026-01-01" });
    const ok = await evaluateSend(fakeDb(world()), rep, facts, { mailboxId: "m1" });
    expect(ok.inbox.mailboxId).toBe("m1");
    await expect(evaluateSend(fakeDb(world()), rep, facts, { mailboxId: "m2" })).rejects.toMatchObject({ status: 409, message: expect.stringContaining("not in Pricing's pool") });
  });
  it("tells the person plainly when none of their inboxes are in the pool", async () => {
    usage.inboxesForUser.mockResolvedValue({ inboxes: [OWN, OTHER], cfg: { protectCore: "off", perAddressMax: 30, warnAt: 25 }, day: "2026-01-01" });
    const w = world({ programs: [{ id: "g1", name: "Pricing", status: "active", allow_own_inbox: false, deleted_at: null }] });
    await expect(evaluateSend(fakeDb(w), rep, facts, {})).rejects.toMatchObject({ status: 409, message: expect.stringContaining("do not have access") });
  });
  it("changes nothing for a program with no pool", async () => {
    usage.inboxesForUser.mockResolvedValue({ inboxes: [OWN, OTHER], cfg: { protectCore: "off", perAddressMax: 30, warnAt: 25 }, day: "2026-01-01" });
    const v = await evaluateSend(fakeDb(world({ program_mailboxes: [] })), rep, facts, { mailboxId: "m2" });
    expect(v.inbox.mailboxId).toBe("m2");
  });
});

describe("the send queue", () => {
  it("shows an email as blocked, with the reason, when the person has no inbox in the pool", async () => {
    usage.inboxesForUser.mockResolvedValue({ inboxes: [OWN, OTHER], cfg: { protectCore: "off", perAddressMax: 30, warnAt: 25, bulkMax: 50, paceSeconds: 60, appSend: true }, day: "2026-01-01" });
    const w = world({ programs: [{ id: "g1", name: "Pricing", status: "active", allow_own_inbox: false, deleted_at: null }] });
    const q = await loadSendQueue(fakeDb(w), rep, "mine");
    expect(q.rows).toHaveLength(1);
    expect(q.rows[0]).toMatchObject({ status: "blocked", from: "No pool inbox" });
    expect(q.rows[0].reason).toContain("Pricing");
  });
  it("sends the same email from a pool inbox when the person has one", async () => {
    usage.inboxesForUser.mockResolvedValue({ inboxes: [OWN, POOL, OTHER], cfg: { protectCore: "off", perAddressMax: 30, warnAt: 25, bulkMax: 50, paceSeconds: 60, appSend: true }, day: "2026-01-01" });
    const w = world({ programs: [{ id: "g1", name: "Pricing", status: "active", allow_own_inbox: false, deleted_at: null }] });
    const q = await loadSendQueue(fakeDb(w), rep, "mine");
    expect(q.rows[0]).toMatchObject({ from: "pricing@outreach.co", fromMailboxId: "m1" });
    expect(["ready", "warn"]).toContain(q.rows[0].status);
  });
});
