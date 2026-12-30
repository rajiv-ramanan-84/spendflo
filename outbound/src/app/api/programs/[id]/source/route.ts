import type { NextRequest } from "next/server";
import { z } from "zod";
import { withUser } from "@/lib/api/handler";
import { ActionError } from "@/lib/campaigns/actions";
import { disconnectProgramSource, saveProgramSource } from "@/lib/programs/source";
import { isManager } from "@/lib/programs/service";
import { runSheetSync } from "@/lib/sheet-sync/run";

export const runtime = "nodejs";
export const maxDuration = 300;

const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("save"), sheet: z.string(), masterTab: z.string().optional(), contactsTab: z.string().optional(), idCode: z.string() }),
  z.object({ action: z.literal("check") }),
  z.object({ action: z.literal("sync") }),
  z.object({ action: z.literal("disconnect") }),
]);

/** Connect a program's sheet, check it without writing anything, sync it now, or switch it off. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const b = Body.safeParse(await req.json().catch(() => null));
  return withUser(async ({ user, db }) => {
    if (!b.success) throw new ActionError("Check the request");
    if (!isManager(user)) throw new ActionError("Only managers and admins can do this", 403);
    switch (b.data.action) {
      case "save": return saveProgramSource(db, user, id, b.data);
      case "disconnect": return disconnectProgramSource(db, user, id);
      case "check":
      case "sync": {
        // The sync reads and writes with the service account, so it goes through the same runner as the hourly job.
        try {
          const r = await runSheetSync({ programId: id, dryRun: b.data.action === "check", triggeredBy: user.id });
          const s = r.sources[0];
          return { synced: r.ok, dryRun: r.dryRun, counts: s.counts, fatal: s.fatal, missingWritebackColumns: s.missingWritebackColumns };
        } catch (e) {
          throw new ActionError((e as Error).message, 502);
        }
      }
    }
  });
}
