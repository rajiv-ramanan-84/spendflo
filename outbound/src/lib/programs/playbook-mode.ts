/**
 * Which playbook a program drafts from. Pure, so it is tested.
 *
 * standard: the original Coupa playbook (three plays and their signal rules).
 * own: the program's own approved playbook only. No Coupa plays. No approved playbook means no drafts.
 */

export type PlaybookMode = "standard" | "own";
export const MODE_LABEL: Record<PlaybookMode, string> = { standard: "Coupa playbook (three plays)", own: "Its own playbook" };

export const asMode = (v: unknown): PlaybookMode => (v === "own" ? "own" : "standard");

export type Drafting = { ok: true } | { ok: false; message: string };

export function canDraft(mode: PlaybookMode, hasApproved: boolean, programName: string): Drafting {
  if (mode === "own" && !hasApproved) {
    return { ok: false, message: `${programName} uses its own playbook and none is approved yet. Upload one in Settings, Programs, ${programName}, Playbook, and have a manager approve it.` };
  }
  return { ok: true };
}

/** What Claude is told when a program is not on the Coupa plays. */
export const OWN_PLAYBOOK_NOTE = [
  "# THIS PROGRAM HAS ITS OWN PLAYBOOK",
  "",
  "This program does not use the three Coupa plays (redlining, renewals, guided buying). Ignore any instruction above that depends on them, including matching an account to a Coupa play and setting job from a Coupa play. Set job to \"other\".",
  "The request's play, when present, is one of THIS program's plays and its signals are this program's signals. The PROGRAM CONFIGURATION and PROGRAM PLAYBOOK sections below hold the plays, who to write to, the proof you may use and what never to say. Take the angle, the buyers, the proof and the tone from them, and cite only signals the request marks as counting.",
  "When the request has no play, the account has no live trigger: write a short, low-key sequence and flag it.",
  "The output format, the rules about facts and dates, the approved proof points and the sending rules still apply in full.",
].join("\n");
