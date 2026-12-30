import { normalizeDomain } from "./identity";
import type { DqIssue, SyncPlan } from "./plan";

/**
 * The same company or person in two programs' sheets would be contacted twice. Nothing is held back (a person decides),
 * but each one is flagged in Data quality on the sheet that brought it in second. Pure.
 */
export type OtherAccount = { sheetAccountId: string; name: string; domain: string | null; program: string };
export type OtherContact = { sheetContactKey: string; fullName: string; email: string | null; program: string };

export function crossProgramFlags(
  plan: Pick<SyncPlan, "accounts" | "contacts">,
  others: { accounts: readonly OtherAccount[]; contacts: readonly OtherContact[] },
): DqIssue[] {
  const out: DqIssue[] = [];
  const byDomain = new Map<string, OtherAccount>();
  for (const a of others.accounts) {
    const d = normalizeDomain(a.domain);
    if (d && !byDomain.has(d)) byDomain.set(d, a);
  }
  for (const a of plan.accounts) {
    const d = normalizeDomain(a.fields.domain);
    const hit = d ? byDomain.get(d) : undefined;
    if (hit) out.push({ tab: "master", row: a.row, key: a.sheetAccountId, type: "account_in_other_program", details: `${a.fields.name} is already in ${hit.program} as ${hit.name} (${hit.sheetAccountId}). Check that the two programs are not both contacting them` });
  }
  const byEmail = new Map<string, OtherContact>();
  for (const c of others.contacts) {
    const e = c.email?.trim().toLowerCase();
    if (e && !byEmail.has(e)) byEmail.set(e, c);
  }
  for (const c of plan.contacts) {
    const e = c.fields.email?.trim().toLowerCase();
    const hit = e ? byEmail.get(e) : undefined;
    if (hit) out.push({ tab: "contacts", row: c.row, key: c.fields.full_name || c.sheetContactKey, type: "person_in_other_program", details: `${c.fields.full_name} is also in ${hit.program} (${hit.sheetContactKey}). They could get two sequences` });
  }
  return out;
}
