import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { SessionUser } from "@/lib/auth/session";
import { ActionError } from "@/lib/campaigns/actions";
import { assertBudget } from "@/lib/claude/budget";
import { callClaude } from "@/lib/claude/call";
import { quoteData } from "@/lib/claude/payload";
import { ConfigDraftSchema } from "@/lib/claude/schemas";
import { loadPlanningContext } from "@/lib/campaigns/context";
import { logActivity } from "@/lib/activity/log";
import { assessConfig, mergeSuggestion, type ProgramConfig } from "@/lib/playbook/program-catalog";
import { canDo } from "./playbook-rules";
import { loadConfig } from "./playbook";

/**
 * "Build from my playbook" and "Fill the gaps": Claude reads the playbook text and proposes plays, signals and outcome.
 * Nothing is saved here. The owner sees the proposal in the editor, changes what is wrong, and saves.
 */
export async function suggestConfig(db: SupabaseClient, user: SessionUser, programId: string, versionId: string, current?: ProgramConfig | null) {
  if (user.role !== "admin" && user.role !== "manager") throw new ActionError("Only managers and admins can change a program playbook", 403);
  const { data: v } = await db.from("program_playbooks").select("id, program_id, title, body, status, created_by, submitted_by").eq("id", versionId).eq("program_id", programId).maybeSingle();
  if (!v) throw new ActionError("That playbook version was not found", 404);
  const ok = canDo("edit", { status: v.status as never, submittedBy: v.submitted_by as string | null, createdBy: v.created_by as string | null }, { id: user.id!, role: user.role });
  if (!ok.ok) throw new ActionError(ok.reason, 409);
  await assertBudget(db, "re-plan");
  // Work from what is on screen, which can be ahead of what is saved.
  const now = current ?? (await loadConfig(db, versionId)).config;
  const gaps = assessConfig(now);
  const p = await loadPlanningContext(db);

  const res = await callClaude({
    kind: "playbook_config", model: p.settings.default_model, skillText: "", schema: ConfigDraftSchema,
    payload: { call: "playbook_config", playbook_text: quoteData(String(v.body).slice(0, 20000)), current_config: now, gaps: gaps.map((g) => ({ section: g.section, level: g.level, message: g.message })) },
  });
  // Logging must never block the owner; the enum value arrives with go-live file 14.
  await db.from("claude_calls").insert({ call_type: "playbook_config", model: res.model, status: res.ok ? "ok" : "failed", attempts: res.attempts, input_tokens: res.usage?.input ?? 0, output_tokens: res.usage?.output ?? 0, cost_usd: res.usage?.costUsd ?? 0, requested_by: user.id });
  if (!res.ok) throw new ActionError(res.message, 502);

  const d = res.data;
  const merged = mergeSuggestion(now, { goal: d.goal, win_label: d.win_label, audience: d.audience, disqualifiers: d.disqualifiers, plays: d.plays, signals: d.signals, assumptions: d.assumptions, questions: d.questions });
  await logActivity(db, { entityType: "program", entityId: programId, action: "playbook_config_suggested", actorId: user.id, after: { added: merged.added.length } });
  return { config: merged.config, added: merged.added, assumptions: merged.assumptions, questions: merged.questions, gaps: assessConfig(merged.config), cost: res.usage?.costUsd ?? null };
}
