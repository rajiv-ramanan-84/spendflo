import type { NextRequest } from "next/server";
import { z } from "zod";
import { withUser } from "@/lib/api/handler";
import { cancelQueued } from "@/lib/sending/app-send";

const Body = z.object({ stepIds: z.array(z.string().uuid()).max(500).optional() });

/** Stop: takes queued emails back out. Anything already sending has gone. */
export async function POST(req: NextRequest) {
  const body = Body.safeParse(await req.json().catch(() => ({})));
  return withUser(async ({ user, db }) => cancelQueued(db, user, body.success ? body.data.stepIds : undefined));
}
