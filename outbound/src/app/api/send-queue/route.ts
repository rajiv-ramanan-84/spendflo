import type { NextRequest } from "next/server";
import { z } from "zod";
import { withUser } from "@/lib/api/handler";
import { enqueueBulk, loadSendQueue } from "@/lib/sending/app-send";

export const maxDuration = 120;

/** Today's ready emails with a verdict on each. `?scope=team` adds the shared inboxes managers run. */
export async function GET(req: NextRequest) {
  const scope = req.nextUrl.searchParams.get("scope") === "team" ? "team" : "mine";
  return withUser(async ({ user, db }) => ({ queue: await loadSendQueue(db, user, scope) }));
}

const Body = z.object({ stepIds: z.array(z.string().uuid()).max(500) });

/** Line the ticked emails up to go out, paced. The page waits out the 15 second undo first. */
export async function POST(req: NextRequest) {
  const body = Body.safeParse(await req.json().catch(() => null));
  return withUser(async ({ user, db }) => enqueueBulk(db, user, body.success ? body.data.stepIds : []));
}
