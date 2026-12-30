import type { NextRequest } from "next/server";
import { z } from "zod";
import { withUser } from "@/lib/api/handler";
import { ActionError } from "@/lib/campaigns/actions";
import { updateProgramSettings } from "@/lib/programs/service";

const Body = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  description: z.string().trim().max(500).nullish(),
  ownerId: z.string().uuid().nullish(),
  slackChannelId: z.string().trim().regex(/^[CG][A-Z0-9]{6,}$/, "Channel ID looks like C0123ABCD").or(z.literal("")).nullish(),
  notify: z.record(z.string(), z.boolean()).optional(),
  alwaysPositive: z.boolean().optional(),
  targets: z.object({ launched: z.number().int().min(0).max(100000).nullish(), penetration: z.number().min(0).max(100).nullish(), replies: z.number().int().min(0).max(100000).nullish(), meetings: z.number().int().min(0).max(100000).nullish() }).optional(),
  startsOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).or(z.literal("")).nullish(),
  endsOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).or(z.literal("")).nullish(),
});

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const body = Body.safeParse(await req.json().catch(() => null));
  return withUser(({ user, db }) => {
    if (!body.success) throw new ActionError(body.error.issues[0]?.message ?? "Check the fields");
    return updateProgramSettings(db, user, id, body.data);
  });
}
