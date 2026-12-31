import { describe, expect, it } from "vitest";
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { ADD_PERSON_SQL, allGuideLinks, ASSISTANT, DAY_FLOW, FIRST_WEEK, GLOSSARY, RULES, WHO_TO_ASK, readinessOf, welcomeMessage } from "@/lib/guide/content";

/** Every page route the app serves, from the folders, so a link in the guide can never point at nothing. */
function routes(dir = join(process.cwd(), "src/app/(app)"), base = ""): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...routes(p, name.startsWith("(") ? base : `${base}/${name}`));
    else if (name === "page.tsx") out.push(base || "/");
  }
  return out;
}
const ALL = routes();
const served = (href: string) => {
  const path = href.split("?")[0];
  return ALL.some((r) => r === path || new RegExp(`^${r.replace(/\[[^\]]+\]/g, "[^/]+")}$`).test(path));
};

describe("the guide", () => {
  it("only links to screens that exist", () => {
    expect(ALL.length).toBeGreaterThan(10);
    const dead = allGuideLinks().filter((h) => !served(h));
    expect(dead).toEqual([]);
  });

  it("every role has a first week, and each role includes the one below it", () => {
    expect(FIRST_WEEK.member.length).toBeGreaterThanOrEqual(6);
    expect(FIRST_WEEK.manager.slice(0, FIRST_WEEK.member.length)).toEqual(FIRST_WEEK.member);
    expect(FIRST_WEEK.admin.slice(0, FIRST_WEEK.manager.length)).toEqual(FIRST_WEEK.manager);
    expect(FIRST_WEEK.admin.length).toBeGreaterThan(FIRST_WEEK.manager.length);
  });

  it("keeps to the house style: no em dashes, no empty text", () => {
    const all = [
      ...Object.values(FIRST_WEEK).flat().map((s) => s.text),
      ...(DAY_FLOW.steps ?? []).map((s) => s.text),
      ...[RULES, ASSISTANT, WHO_TO_ASK].flatMap((s) => [s.title, s.lead, ...(s.bullets ?? [])]),
      ...GLOSSARY.map(([, meaning]) => meaning),
      welcomeMessage({ name: "Priya Shah", role: "admin", appUrl: "https://app.example.com", from: "Rajiv Ramanan" }),
      ...readinessOf({ gmailStatus: "missing", slackSet: false, signatureSet: false, accounts: 0, loggedIn: false, emailsSent: 0 }).items.map((i) => i.hint),
    ];
    expect(all.every((t) => t.trim().length > 10)).toBe(true);
    expect([...all, ...GLOSSARY.map(([t]) => t)].filter((t) => /—|–/.test(t))).toEqual([]);
  });

  it("explains every word it uses in the glossary once", () => {
    const terms = GLOSSARY.map(([t]) => t);
    expect(new Set(terms).size).toBe(terms.length);
    for (const must of ["Program", "Play", "Level", "Re-plan", "Pool", "Playbook"]) expect(terms).toContain(must);
  });

  it("adding a person is a single statement with placeholders, never a real address", () => {
    expect(ADD_PERSON_SQL).toContain("insert into users");
    expect(ADD_PERSON_SQL).not.toMatch(/@spendflo\.com/);
  });
});

describe("the welcome message", () => {
  const m = (role: "member" | "manager" | "admin") => welcomeMessage({ name: "Priya Shah", role, appUrl: "https://app.example.com/", from: "Rajiv Ramanan" });
  it("greets by first name, links to the guide once, and signs off with the sender's first name", () => {
    const t = m("member");
    expect(t.startsWith("Hi Priya, welcome to the team.")).toBe(true);
    expect(t).toContain("https://app.example.com/guide");
    expect(t).not.toContain("//guide");
    expect(t.trim().endsWith("Rajiv")).toBe(true);
    expect(t).not.toContain("Shah");
  });
  it("adds the program line for managers and admins only", () => {
    expect(m("member")).not.toContain("run programs");
    expect(m("manager")).toContain("As a manager you also run programs");
    expect(m("admin")).toContain("As an admin you also run programs");
  });
  it("copes with a missing name or sender", () => {
    expect(welcomeMessage({ name: "  ", role: "member", appUrl: "https://a.co" }).startsWith("Hi there,")).toBe(true);
  });
});

describe("who is set up", () => {
  const base = { gmailStatus: "ok", slackSet: true, signatureSet: true, accounts: 4, loggedIn: true, emailsSent: 3 };
  it("is ready when the four basics are done, whatever the rest says", () => {
    expect(readinessOf({ ...base, accounts: 0, emailsSent: 0 })).toMatchObject({ ready: true, done: 4 });
    expect(readinessOf(base)).toMatchObject({ ready: true, done: 6 });
  });
  it("names exactly what is missing, with a hint for each", () => {
    const r = readinessOf({ ...base, gmailStatus: "expired", slackSet: false });
    expect(r.ready).toBe(false);
    expect(r.items.filter((i) => !i.ok).map((i) => i.key)).toEqual(["gmail", "slack"]);
    expect(r.items.find((i) => i.key === "gmail")!.hint).toContain("expired");
    expect(r.items.find((i) => i.key === "slack")!.href).toBe("/settings/data/slack");
  });
  it("a brand new person has nothing done", () => {
    expect(readinessOf({ gmailStatus: "missing", slackSet: false, signatureSet: false, accounts: 0, loggedIn: false, emailsSent: 0 })).toMatchObject({ ready: false, done: 0 });
  });
});
