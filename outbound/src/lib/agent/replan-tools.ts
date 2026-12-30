import "server-only";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { ActionError } from "@/lib/campaigns/actions";
import { listPrograms, accountCounts } from "@/lib/programs/service";
import { effectiveStatus, statusLabel } from "@/lib/programs/status";
import { previewReplan, type ReplanTarget } from "@/lib/replan/service";
import { proposeReplanAction } from "./actions";
import type { AgentTool } from "./tools";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const esc = (s: string) => s.replace(/[%_]/g, "");

type Resolved = { target: ReplanTarget; label: string } | { choices: string[] } | { none: true };

/** Names are matched, never guessed. Two matches come back as a question. */
async function resolveTarget(db: SupabaseClient, scope: ReplanTarget["scope"], ref: string, account?: string): Promise<Resolved> {
  if (scope === "program") {
    const rows = UUID.test(ref)
      ? (await db.from("programs").select("id, name").eq("id", ref).is("deleted_at", null)).data ?? []
      : (await db.from("programs").select("id, name").ilike("name", `%${esc(ref)}%`).is("deleted_at", null).limit(6)).data ?? [];
    const exact = rows.find((r) => (r.name as string).toLowerCase() === ref.toLowerCase());
    const hit = exact ?? (rows.length === 1 ? rows[0] : null);
    if (hit) return { target: { scope, id: hit.id as string }, label: hit.name as string };
    return rows.length ? { choices: rows.map((r) => r.name as string) } : { none: true };
  }
  if (scope === "account") {
    const rows = UUID.test(ref)
      ? (await db.from("accounts").select("id, name").eq("id", ref).is("deleted_at", null)).data ?? []
      : (await db.from("accounts").select("id, name").ilike("name", `%${esc(ref)}%`).is("deleted_at", null).limit(6)).data ?? [];
    const exact = rows.find((r) => (r.name as string).toLowerCase() === ref.toLowerCase());
    const hit = exact ?? (rows.length === 1 ? rows[0] : null);
    if (hit) return { target: { scope, id: hit.id as string }, label: hit.name as string };
    return rows.length ? { choices: rows.map((r) => r.name as string) } : { none: true };
  }
  // A person: match the name, narrow by account if one was given, and show the account so two Sarahs are never confused.
  const people = UUID.test(ref)
    ? (await db.from("contacts").select("id, full_name, account_id").eq("id", ref).is("deleted_at", null)).data ?? []
    : (await db.from("contacts").select("id, full_name, account_id").ilike("full_name", `%${esc(ref)}%`).is("deleted_at", null).limit(12)).data ?? [];
  if (!people.length) return { none: true };
  const accts = (await db.from("accounts").select("id, name").in("id", [...new Set(people.map((p) => p.account_id as string))])).data ?? [];
  const nameOf = new Map(accts.map((a) => [a.id as string, a.name as string]));
  const narrowed = account ? people.filter((p) => (nameOf.get(p.account_id as string) ?? "").toLowerCase().includes(account.toLowerCase())) : people;
  const exact = narrowed.filter((p) => (p.full_name as string).toLowerCase() === ref.toLowerCase());
  const pool = exact.length ? exact : narrowed;
  if (pool.length === 1) return { target: { scope, id: pool[0].id as string }, label: `${pool[0].full_name} at ${nameOf.get(pool[0].account_id as string)}` };
  return pool.length ? { choices: pool.map((p) => `${p.full_name} at ${nameOf.get(p.account_id as string)}`) } : { none: true };
}

export const REPLAN_TOOLS: AgentTool[] = [
  {
    name: "list_programs",
    description: "The programs (motions) and their status: active, muted or paused, how many accounts, who owns each. Use it to answer 'which programs are paused' or before re-planning a program.",
    schema: z.object({}),
    run: async ({ db }) => {
      const [programs, counts] = await Promise.all([listPrograms(db), accountCounts(db)]);
      return { programs: programs.map((p) => ({ name: p.name, status: effectiveStatus(p), label: statusLabel(p), accounts: counts.get(p.id) ?? 0, default: p.is_default, pause_reason: p.pause_reason })) };
    },
  },
  {
    name: "propose_replan",
    description: "Move dates for one account, one person, or a whole program so their open steps start on or after a date. Keeps the order, spacing and wording; respects weekends, holidays and sending limits; leaves done steps, people who replied and do-not-contact alone. This does NOT change anything: it shows the person a preview card and they approve it. Use when:\n- 'replan Acme after 2 Jan' -> scope account, when 'after', date 2027-01-02 (the first step lands on the next working day after it)\n- 'push Sarah Chen to start 5 Jan' -> scope person, when 'from'\n- 'pause the CPG program and replan everything after 2 Jan' -> scope program (managers only; ask them to pause it too in Settings, Programs)\nThe date must be YYYY-MM-DD in the future. If the person gives no year, use the next occurrence. This only moves dates. It does not rewrite copy: for a rewrite after a reply, tell them to use Re-plan on the reply.",
    schema: z.object({
      scope: z.enum(["account", "person", "program"]),
      target: z.string().min(1).describe("Account name, the person's full name, or the program name"),
      account: z.string().optional().describe("For a person: their account, when the name is not unique"),
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe("YYYY-MM-DD"),
      when: z.enum(["after", "from"]).describe("after: 'post 2 Jan', 'after 2 Jan'. from: 'start on 5 Jan', 'from 5 Jan'"),
      allow_earlier: z.boolean().optional().describe("Only when the person says to pull campaigns earlier"),
    }),
    run: async (ctx, i: { scope: ReplanTarget["scope"]; target: string; account?: string; date: string; when: "after" | "from"; allow_earlier?: boolean }) => {
      if (!ctx.run) return { error: "Proposals are only possible during a chat." };
      const r = await resolveTarget(ctx.db, i.scope, i.target, i.account);
      if ("none" in r) return { error: `I could not find a ${i.scope === "person" ? "person" : i.scope} called "${i.target}". Ask the person which one they mean.` };
      if ("choices" in r) return { needs_choice: true, question: `More than one match for "${i.target}". Ask which: ${r.choices.join("; ")}` };
      const start = { kind: i.when, date: i.date } as const;
      let p;
      try {
        p = await previewReplan(ctx.db, ctx.user, r.target, start, { allowEarlier: i.allow_earlier });
      } catch (e) {
        if (e instanceof ActionError) return { error: e.message };
        throw e;
      }
      if (!p.plan.ok) return { error: p.plan.errors[0] ?? "Nothing to change." };
      const lines = [p.text, ...p.plan.warnings];
      if (p.plan.needsSecondConfirm) lines.push(`This is a big change (${p.plan.summary.steps} steps${r.target.scope === "program" ? ", a whole program" : ""}). You will be asked to confirm it again on the card.`);
      const summary = lines.join("\n");
      const title = `Re-plan ${r.label} ${i.when} ${i.date}`;
      const a = await proposeReplanAction(ctx.db, { runId: ctx.run.runId, threadId: ctx.run.threadId, userId: ctx.user.id!, title, target: r.target, start, allowEarlier: !!i.allow_earlier, summary, steps: p.plan.summary.steps, needsConfirm: p.plan.needsSecondConfirm, requestText: title });
      ctx.run.onAction({ id: a.id, title, summary, settingId: "replan", input: { scope: i.scope, target: r.label, date: i.date, when: i.when }, kind: "replan", needsConfirm: p.plan.needsSecondConfirm });
      return { proposed: true, status: "Waiting for the person to approve the card. Nothing has changed yet.", preview: p.text, first_step: p.plan.summary.firstDate, last_step: p.plan.summary.lastDate, warnings: p.plan.warnings };
    },
  },
];
