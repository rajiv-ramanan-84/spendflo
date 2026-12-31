import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { readinessOf, type GuideRole, type Readiness } from "./content";

export type TeamMember = { id: string; name: string; email: string; role: GuideRole; readiness: Readiness };

/** Every active person with the facts that say whether they are set up. For the "get someone started" panel. */
export async function loadTeamReadiness(db: SupabaseClient): Promise<TeamMember[]> {
  const { data: users } = await db.from("users").select("id, name, email, role, google_token_status, slack_user_id, last_login_at").eq("active", true).order("name");
  const people = users ?? [];
  if (!people.length) return [];
  const ids = people.map((u) => u.id as string);
  const [{ data: sigs }, { data: owned }, { data: sent }] = await Promise.all([
    db.from("writing_rules").select("key, signature, version_no").eq("scope", "sender").in("key", ids).order("version_no", { ascending: false }),
    db.from("accounts").select("owner_id").in("owner_id", ids).is("deleted_at", null).eq("archived", false).limit(5000),
    db.from("steps").select("completed_by").in("completed_by", ids).eq("channel", "email").eq("status", "done").limit(5000),
  ]);
  const sig = new Map<string, boolean>();
  for (const r of sigs ?? []) if (!sig.has(r.key as string)) sig.set(r.key as string, String(r.signature ?? "").trim().length > 0);
  const count = (rows: Array<Record<string, unknown>> | null, key: string) => {
    const m = new Map<string, number>();
    for (const r of rows ?? []) m.set(r[key] as string, (m.get(r[key] as string) ?? 0) + 1);
    return m;
  };
  const accounts = count(owned, "owner_id");
  const emails = count(sent, "completed_by");
  return people.map((u) => ({
    id: u.id as string, name: u.name as string, email: u.email as string, role: (u.role as GuideRole) ?? "member",
    readiness: readinessOf({
      gmailStatus: String(u.google_token_status ?? "missing"), slackSet: !!u.slack_user_id, signatureSet: sig.get(u.id as string) ?? false,
      accounts: accounts.get(u.id as string) ?? 0, loggedIn: !!u.last_login_at, emailsSent: emails.get(u.id as string) ?? 0,
    }),
  }));
}
