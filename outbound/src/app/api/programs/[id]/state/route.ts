import type { NextRequest } from "next/server";
import { z } from "zod";
import { withUser } from "@/lib/api/handler";
import { ActionError } from "@/lib/campaigns/actions";
import { muteProgram, pauseProgram, unmuteProgram } from "@/lib/programs/service";
import { resumeProgram } from "@/lib/replan/service";

export const maxDuration = 60;

const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("pause"), reason: z.string().trim().max(300).nullish() }),
  z.object({ action: z.literal("mute"), preset: z.enum(["1d", "3d", "monday", "forever"]) }),
  z.object({ action: z.literal("unmute") }),
  z.object({ action: z.literal("resume"), startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish(), keepDates: z.boolean().optional(), confirmLarge: z.boolean().optional() }),
]);

/** One endpoint for the four things you can do to a program's state. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const b = Body.safeParse(await req.json().catch(() => null));
  return withUser(async ({ user, db }) => {
    if (!b.success) throw new ActionError("Check the request");
    switch (b.data.action) {
      case "pause": return pauseProgram(db, user, id, b.data.reason ?? null);
      case "mute": return muteProgram(db, user, id, b.data.preset);
      case "unmute": return unmuteProgram(db, user, id);
      case "resume": {
        const r = await resumeProgram(db, user, id, { startDate: b.data.startDate ?? null, keepDates: b.data.keepDates, confirmLarge: b.data.confirmLarge });
        return { replanned: r.replanned ? { steps: r.replanned.summary.steps, runId: r.replanned.runId, undoUntil: r.replanned.undoUntil } : null };
      }
    }
  });
}
