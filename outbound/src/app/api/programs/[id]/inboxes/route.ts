import type { NextRequest } from "next/server";
import { withUser } from "@/lib/api/handler";
import { ActionError } from "@/lib/campaigns/actions";
import { PoolInput, saveProgramPool } from "@/lib/programs/service";

export const runtime = "nodejs";

/** Choose which connected mailboxes this program sends from. An empty list lifts the limit. */
export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const b = PoolInput.safeParse(await req.json().catch(() => null));
  return withUser(async ({ user, db }) => {
    if (!b.success) throw new ActionError("Check the request");
    return saveProgramPool(db, user, id, b.data);
  });
}
