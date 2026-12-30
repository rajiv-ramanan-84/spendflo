import type { NextRequest } from "next/server";
import { z } from "zod";
import { withUser } from "@/lib/api/handler";
import { ActionError } from "@/lib/campaigns/actions";
import { undoReplanRun } from "@/lib/replan/service";

export async function POST(req: NextRequest) {
  const b = z.object({ runId: z.string().uuid() }).safeParse(await req.json().catch(() => null));
  return withUser(({ user, db }) => {
    if (!b.success) throw new ActionError("Check the request");
    return undoReplanRun(db, user, b.data.runId);
  });
}
