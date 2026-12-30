import { addDays, dayOfWeek, todayIn, type IsoDate } from "@/lib/calendar/dates";

/**
 * Program status, in plain terms.
 *  active: normal
 *  muted:  everything works, Slack stays quiet (until a time, or until someone turns it back on)
 *  paused: stopped. Nothing sends, nothing is due, no launches. Replies are still detected. Pause also mutes.
 */
export type ProgramStatus = "active" | "muted" | "paused";

export type StatusFacts = { status: string; muted_until: string | null };

/** A mute wakes up by itself. Pause never does: someone has to resume. */
export function effectiveStatus(p: StatusFacts, now: Date = new Date()): ProgramStatus {
  if (p.status === "paused") return "paused";
  if (p.status === "muted") return p.muted_until && Date.parse(p.muted_until) <= now.getTime() ? "active" : "muted";
  return "active";
}

export const isQuiet = (s: ProgramStatus) => s !== "active";

export type SnoozePreset = "1d" | "3d" | "monday" | "forever";

/** The moment a snooze ends. 08:00 India time, so "until Monday" means Monday morning. Null means until turned back on. */
export function snoozeUntil(preset: SnoozePreset, now: Date = new Date(), tz = "Asia/Kolkata"): string | null {
  if (preset === "forever") return null;
  const today: IsoDate = todayIn(tz, now);
  let day: IsoDate;
  if (preset === "1d") day = addDays(today, 1);
  else if (preset === "3d") day = addDays(today, 3);
  else {
    const dow = dayOfWeek(today); // 0 Sun .. 6 Sat
    day = addDays(today, ((8 - dow) % 7) || 7);
  }
  // 08:00 in India is 02:30 UTC.
  return `${day}T02:30:00.000Z`;
}

const fmt = (iso: string, tz = "Asia/Kolkata") => new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: tz }).format(new Date(iso));

/** The chip text people see next to a program. */
export function statusLabel(p: StatusFacts & { paused_at?: string | null }, now: Date = new Date()): string {
  const s = effectiveStatus(p, now);
  if (s === "paused") return p.paused_at ? `Paused since ${fmt(p.paused_at)}` : "Paused";
  if (s === "muted") return p.muted_until ? `Muted until ${fmt(p.muted_until)}` : "Muted";
  return "Active";
}
