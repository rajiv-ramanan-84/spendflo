import { SIGNAL_ID_RE, PLAY_CODES, PLAY_JOB, PLAY_NAME, PLAY_SHORT, signalDef } from "./catalog";
import type { Catalog } from "./config-model";

export * from "./config-model";

export const COUPA_CATALOG: Catalog = {
  kind: "coupa",
  codes: PLAY_CODES,
  signalDef: (id) => signalDef(id),
  job: (c) => PLAY_JOB[c as keyof typeof PLAY_JOB] ?? "other",
  name: (c) => PLAY_NAME[c as keyof typeof PLAY_NAME] ?? c,
  short: (c) => PLAY_SHORT[c as keyof typeof PLAY_SHORT] ?? c,
  idRe: SIGNAL_ID_RE,
  angle: (note) => {
    const t = (note ?? "").toLowerCase();
    if (/redlin|contract review|supplier paper/.test(t)) return "A1";
    if (/renewal/.test(t)) return "A2";
    if (/guided buying|catalog|requester|maverick|off-catalog/.test(t)) return "A3";
    return null;
  },
};

