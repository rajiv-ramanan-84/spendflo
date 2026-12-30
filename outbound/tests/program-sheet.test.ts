import { describe, expect, it, vi } from "vitest";
import { assignAccountIds, assignContactIds, idScheme, PRIMARY_SCHEME } from "@/lib/sheet-sync/identity";
import { planSync, type SyncSnapshot } from "@/lib/sheet-sync/plan";
import { crossProgramFlags } from "@/lib/sheet-sync/cross";
import { parseSheetId, sourceKeyOfAccountId } from "@/lib/sheet-sync/sources";
import { contactRows, nextContactNumber } from "@/lib/contacts/sheet-row";
import { suggestCode } from "@/lib/programs/source";
import { fakeDb } from "./helpers/fake-db";

vi.mock("@/lib/jobs/daily", () => ({ refreshPriorities: vi.fn() }));
vi.mock("@/lib/signals-feed/ingest", () => ({ googleFeedIO: vi.fn(), ingestVendorSignals: vi.fn() }));
vi.mock("@/lib/writing/resign", () => ({ resignOpenSteps: vi.fn() }));
vi.mock("@/lib/playbook/overnight", () => ({ queueOvernightDrafts: vi.fn(async () => 0) }));
vi.mock("@/lib/playbook/service", () => ({ refreshPlays: vi.fn() }));
vi.mock("@/lib/google/sheets", () => ({ readTab: vi.fn(), writeCells: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ supabaseAdmin: () => null }));

import { syncFromValues } from "@/lib/sheet-sync/run";

const CPG = idScheme("CPG");
const MASTER_HDR = ["Company", "Owner", "Tier", "Status", "ICP Verdict", "Domain", "Last Touch", "Next Step Date", "Contacts Engaged", "Account ID"];
const CONTACT_HDR = ["Full Name", "Title", "Company", "LinkedIn URL", "Best Email", "Contact ID", "Account ID"];
const acct = (name: string, domain: string, id = "") => [name, "Sid", "A", "", "FIT", domain, "", "", "", id];
const person = (name: string, company: string, email: string, id = "", acctId = "") => [name, "Head of Procurement", company, `https://linkedin.com/in/${name.toLowerCase().replace(/ /g, "")}`, email, id, acctId];
const snap = (over: Partial<SyncSnapshot> = {}): SyncSnapshot => ({ accounts: new Map(), contacts: new Map(), dncEmails: new Set(), dncLinkedIns: new Set(), usersByName: new Map([["sid", "u-sid"]]), ...over });

describe("a program's own sheet gets its own IDs", () => {
  it("numbers accounts and people under the code, from 1, never touching the original numbering", () => {
    const a = assignAccountIds([{ row: 2, idCell: "", name: "Kraft", domain: "kraft.com" }, { row: 3, idCell: "", name: "Mars", domain: "mars.com" }], CPG);
    expect(a.map((x) => ("id" in x ? x.id : ""))).toEqual(["ACC-CPG-001", "ACC-CPG-002"]);
    const c = assignContactIds([{ row: 2, idCell: "", fullName: "Ann Lee", email: "ann@kraft.com", linkedinUrl: "", accountId: "ACC-CPG-001" }], CPG);
    expect(c[0]).toMatchObject({ kind: "new", id: "CON-CPG-0001" });
  });

  it("continues after the highest ID already in the sheet", () => {
    const a = assignAccountIds([{ row: 2, idCell: "ACC-CPG-007", name: "Kraft", domain: "kraft.com" }, { row: 3, idCell: "", name: "Mars", domain: "mars.com" }], CPG);
    expect(a.map((x) => ("id" in x ? x.id : ""))).toEqual(["ACC-CPG-007", "ACC-CPG-008"]);
  });

  it("does not recognise the other sheet's IDs as its own, so it assigns a fresh one", () => {
    const [a] = assignAccountIds([{ row: 2, idCell: "ACC-014", name: "Kraft", domain: "kraft.com" }], CPG);
    expect(a).toMatchObject({ kind: "new", id: "ACC-CPG-001" });
    const [b] = assignAccountIds([{ row: 2, idCell: "ACC-CPG-014", name: "Kraft", domain: "kraft.com" }], PRIMARY_SCHEME);
    expect(b).toMatchObject({ kind: "new", id: "ACC-001" });
  });

  it("rejects a code that would clash with the original", () => {
    expect(() => idScheme("ACC")).toThrow();
    expect(() => idScheme("CON")).toThrow();
    expect(() => idScheme("c")).toThrow();
  });

  it("reads which sheet an account belongs to from its ID", () => {
    expect(sourceKeyOfAccountId("ACC-042")).toBe("primary");
    expect(sourceKeyOfAccountId("ACC-CPG-042")).toBe("CPG");
  });

  it("numbers a person added by the contact finder in the right sheet", () => {
    expect(nextContactNumber(["CON-CPG-0004", "CON-0900"], CPG)).toBe(5);
    expect(nextContactNumber(["CON-CPG-0004", "CON-0900"])).toBe(901);
    const [row] = contactRows(CONTACT_HDR, ["CON-CPG-0004"], [{ full_name: "Ann Lee", title: "VP", linkedin_url: "https://linkedin.com/in/ann", location: null, source_url: null, evidence: "" }], { sheetAccountId: "ACC-CPG-001", name: "Kraft" }, CPG);
    expect(row[5]).toBe("CON-CPG-0005");
    expect(row[6]).toBe("ACC-CPG-001");
  });
});

describe("planning one sheet", () => {
  const master = [MASTER_HDR, acct("Kraft", "kraft.com"), acct("Mars", "mars.com", "ACC-CPG-002")];
  const contacts = [CONTACT_HDR, person("Ann Lee", "Kraft", "ann@kraft.com")];

  it("writes the sheet's own IDs back and links people to its accounts", () => {
    const p = planSync(master, contacts, snap(), CPG);
    expect(p.ok).toBe(true);
    expect(p.accounts.map((a) => a.sheetAccountId).sort()).toEqual(["ACC-CPG-002", "ACC-CPG-003"]);
    expect(p.contacts[0]).toMatchObject({ sheetContactKey: "CON-CPG-0001", accountSheetId: "ACC-CPG-003" });
    expect(p.sheetWrites.map((w) => w.value)).toContain("CON-CPG-0001");
  });

  it("flags as deleted only rows that belong to this sheet", () => {
    const s = snap({
      accounts: new Map([
        ["ACC-CPG-009", { id: "x1", ownerId: null, sheetDeleted: false }],
      ]),
    });
    expect(planSync(master, contacts, s, CPG).flagDeletedAccounts).toEqual(["ACC-CPG-009"]);
  });
});

describe("a company or person in two programs", () => {
  const plan = planSync([MASTER_HDR, acct("Kraft Heinz", "kraftheinz.com")], [CONTACT_HDR, person("Ann Lee", "Kraft Heinz", "ann@kraftheinz.com")], snap(), CPG);
  it("is flagged on the sheet that brought it in, naming the other program", () => {
    const flags = crossProgramFlags(plan, {
      accounts: [{ sheetAccountId: "ACC-044", name: "Kraft Heinz Co", domain: "https://www.kraftheinz.com", program: "Coupa signals" }],
      contacts: [{ sheetContactKey: "CON-0310", fullName: "Ann Lee", email: "ANN@kraftheinz.com", program: "Coupa signals" }],
    });
    expect(flags.map((f) => f.type)).toEqual(["account_in_other_program", "person_in_other_program"]);
    expect(flags[0].details).toContain("Coupa signals");
    expect(flags[0].details).toContain("ACC-044");
  });
  it("stays quiet when nothing overlaps", () => {
    expect(crossProgramFlags(plan, { accounts: [{ sheetAccountId: "ACC-001", name: "Other", domain: "other.com", program: "Coupa signals" }], contacts: [] })).toEqual([]);
  });
});

describe("syncing from values with the database in the middle", () => {
  const rows = () => ({
    accounts: [
      { id: "u1", sheet_account_id: "ACC-001", owner_id: null, sheet_deleted_at: null, name: "Cortland", domain: "cortland.com", program_id: "g1", deleted_at: null },
      { id: "u2", sheet_account_id: "ACC-CPG-001", owner_id: null, sheet_deleted_at: null, name: "Kraft", domain: "kraft.com", program_id: "g2", deleted_at: null },
    ],
    contacts: [] as Array<Record<string, unknown>>,
    do_not_contact: [], users: [{ id: "u-sid", name: "Sid", email: "sid@x.com", active: true }],
    programs: [{ id: "g1", name: "Coupa signals", deleted_at: null }, { id: "g2", name: "CPG", deleted_at: null }],
  });

  it("the original sheet does not delete a program sheet's accounts, and the other way round", async () => {
    const db = fakeDb(rows());
    const original = await syncFromValues(db as never, [MASTER_HDR, acct("Cortland", "cortland.com", "ACC-001")], [CONTACT_HDR], { dryRun: true });
    expect(original.plan.flagDeletedAccounts).toEqual([]);
    const cpg = await syncFromValues(db as never, [MASTER_HDR, acct("Kraft", "kraft.com", "ACC-CPG-001")], [CONTACT_HDR], { dryRun: true, source: { key: "CPG", programId: "g2", scheme: CPG } });
    expect(cpg.plan.flagDeletedAccounts).toEqual([]);
    // And a row that really left the program sheet is flagged, but only there.
    const gone = await syncFromValues(db as never, [MASTER_HDR, acct("Someone else", "else.com", "ACC-CPG-002")], [CONTACT_HDR], { dryRun: true, source: { key: "CPG", programId: "g2", scheme: CPG } });
    expect(gone.plan.flagDeletedAccounts).toEqual(["ACC-CPG-001"]);
  });

  it("flags a company already in the other program when asked to cross check", async () => {
    const db = fakeDb(rows());
    const r = await syncFromValues(db as never, [MASTER_HDR, acct("Cortland Partners", "cortland.com")], [CONTACT_HDR], { dryRun: true, crossCheck: true, source: { key: "CPG", programId: "g2", scheme: CPG } });
    expect(r.plan.dq.map((d) => d.type)).toContain("account_in_other_program");
    expect(r.plan.dq.find((d) => d.type === "account_in_other_program")!.details).toContain("Coupa signals");
  });
});

describe("connecting a sheet", () => {
  it("accepts a link or a bare ID, and nothing else", () => {
    const id = "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789";
    expect(parseSheetId(`https://docs.google.com/spreadsheets/d/${id}/edit#gid=0`)).toBe(id);
    expect(parseSheetId(id)).toBe(id);
    expect(parseSheetId("https://example.com/x")).toBeNull();
    expect(parseSheetId("hello")).toBeNull();
  });
  it("suggests a short code from the program name", () => {
    expect(suggestCode("CPG Pricing")).toBe("CP");
    expect(suggestCode("Healthcare")).toBe("HEAL");
    expect(suggestCode("Access Control")).toBe("AC");
    expect(suggestCode("A")).toHaveLength(2);
  });
});
