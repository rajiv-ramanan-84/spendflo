import type { NextRequest } from "next/server";
import { z } from "zod";
import { withUser } from "@/lib/api/handler";
import { ActionError } from "@/lib/campaigns/actions";
import { createProgram, NewPlaybook } from "@/lib/programs/service";

const Body = z.object({ name: z.string().trim().min(2, "Give the program a name").max(80), description: z.string().trim().max(500).nullish(), ownerId: z.string().uuid().nullish(), playbookMode: z.enum(["standard", "own"], { message: "Choose which playbook this program uses" }), playbook: NewPlaybook.nullish() });

export async function POST(req: NextRequest) {
  const body = Body.safeParse(await req.json().catch(() => null));
  return withUser(({ user, db }) => {
    if (!body.success) throw new ActionError(body.error.issues[0]?.message ?? "Check the fields");
    return createProgram(db, user, body.data);
  });
}
