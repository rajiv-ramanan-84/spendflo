import type { NextRequest } from "next/server";
import { z } from "zod";
import { withUser } from "@/lib/api/handler";
import { ActionError } from "@/lib/campaigns/actions";
import { applyReplan, previewReplan } from "@/lib/replan/service";

export const maxDuration = 60;

const Body = z.object({
  scope: z.enum(["account", "person", "program"]),
  id: z.string().uuid(),
  start: z.object({ kind: z.enum(["from", "after"]), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }),
  mode: z.enum(["preview", "apply"]),
  allowEarlier: z.boolean().optional(),
  confirmLarge: z.boolean().optional(),
  requestText: z.string().max(500).nullish(),
});

/** Preview shows what would move and changes nothing. Apply runs it, with an undo for 24 hours. */
export async function POST(req: NextRequest) {
  const b = Body.safeParse(await req.json().catch(() => null));
  return withUser(async ({ user, db }) => {
    if (!b.success) throw new ActionError("Check the date and the scope");
    const target = { scope: b.data.scope, id: b.data.id };
    if (b.data.mode === "preview") {
      const p = await previewReplan(db, user, target, b.data.start, { allowEarlier: b.data.allowEarlier });
      const { plan } = p;
      return {
        preview: {
          ok: plan.ok, text: p.text, label: p.label, startDate: plan.startDate, errors: plan.errors, warnings: plan.warnings, summary: plan.summary, left: plan.left,
          staleCount: plan.stale.length, needsSecondConfirm: plan.needsSecondConfirm, sample: plan.moves.slice(0, 6).map((m) => ({ from: m.from, to: m.to })),
        },
      };
    }
    const r = await applyReplan(db, user, target, b.data.start, { allowEarlier: b.data.allowEarlier, confirmLarge: b.data.confirmLarge, requestText: b.data.requestText ?? null });
    return { applied: { runId: r.runId, undoUntil: r.undoUntil, steps: r.summary.steps, warnings: r.warnings, label: r.label } };
  });
}
