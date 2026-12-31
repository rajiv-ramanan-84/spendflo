import type { NextRequest } from "next/server";
import { z } from "zod";
import { withUser } from "@/lib/api/handler";
import { ActionError } from "@/lib/campaigns/actions";
import { setPlaybookMode } from "@/lib/programs/service";
import { actOnPlaybook, clonePlaybook, createPlaybook, retireLivePlaybook, saveConfig, updatePlaybook, VersionInput } from "@/lib/programs/playbook";
import { suggestConfig } from "@/lib/programs/config-ai";
import { readConfig } from "@/lib/playbook/program-catalog";

export const runtime = "nodejs";

const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("create") }).merge(VersionInput),
  z.object({ action: z.literal("clone"), fromProgramId: z.string().uuid() }),
  z.object({ action: z.literal("update"), versionId: z.string().uuid(), title: z.string(), body: z.string() }),
  z.object({ action: z.enum(["submit", "withdraw", "approve", "reject"]), versionId: z.string().uuid(), note: z.string().max(500).nullish() }),
  z.object({ action: z.literal("config_save"), versionId: z.string().uuid(), config: z.unknown() }),
  z.object({ action: z.literal("config_suggest"), versionId: z.string().uuid(), config: z.unknown().optional() }),
  z.object({ action: z.literal("switch_off") }),
  z.object({ action: z.literal("mode"), mode: z.enum(["standard", "own"]) }),
]);

/** Write, upload, clone, send for approval, approve or send back a program playbook. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const b = Body.safeParse(await req.json().catch(() => null));
  return withUser(async ({ user, db }) => {
    if (!b.success) throw new ActionError(b.error.issues[0]?.message ?? "Check the request");
    const d = b.data;
    switch (d.action) {
      case "create": return createPlaybook(db, user, id, d);
      case "clone": return clonePlaybook(db, user, id, d.fromProgramId);
      case "update": return updatePlaybook(db, user, id, d.versionId, d);
      case "config_save": return saveConfig(db, user, id, d.versionId, d.config);
      case "config_suggest": return suggestConfig(db, user, id, d.versionId, readConfig(d.config));
      case "mode": return setPlaybookMode(db, user, id, d.mode);
      case "switch_off": return retireLivePlaybook(db, user, id);
      default: return actOnPlaybook(db, user, id, d.versionId, d.action, d.note);
    }
  });
}
