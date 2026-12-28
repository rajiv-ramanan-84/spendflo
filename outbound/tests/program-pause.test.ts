import { describe, expect, it, vi } from "vitest";
import type { SessionUser } from "@/lib/auth/session";
import { fakeDb, type Row } from "./helpers/fake-db";

vi.mock("@/lib/activity/log", () => ({ logActivity: vi.fn(async () => undefined) }));

import { loadMetricsSnapshot } from "@/lib/metrics/load";
import { planBulkLaunch } from "@/lib/campaigns/bulk-launch";
import { pausedAccountIds } from "@/lib/programs/service";
import { effectiveStatus, snoozeUntil, statusLabel } from "@/lib/programs/status";

const manager: SessionUser = { authUserId: "a", id: "m1", email: "m@x.com", name: "M", role: "manager", avatarUrl: null };

const tables = (): Record<string, Row[]> => ({
  programs: [{ id: "live", name: "Live", status: "active", deleted_at: null }, { id: "held", name: "Held", status: "paused", deleted_at: null }],
  accounts: [
    { id: "a1", name: "Runs", owner_id: "m1", program_id: "live", archived: false, do_not_contact: false, deleted_at: null, tier: "A", segment: null },
    { id: "a2", name: "Held Co", owner_id: "m1", program_id: "held", archived: false, do_not_contact: false, deleted_at: null, tier: "A", segment: null },
  ],
  contacts: [], contact_tracks: [], steps: [], responses: [], campaign_versions: [], users: [],
  campaigns: [
    { id: "c1", account_id: "a1", owner_id: "m1", status: "active", updated_at: "2026-12-01", deleted_at: null },
    { id: "c2", account_id: "a2", owner_id: "m1", status: "active", updated_at: "2026-12-01", deleted_at: null },
    { id: "c3", account_id: "a2", owner_id: "m1", status: "meeting_booked", updated_at: "2026-12-01", deleted_at: null },
  ],
});

describe("a paused program", () => {
  it("is found by its accounts", async () => {
    expect([...(await pausedAccountIds(fakeDb(tables())))]).toEqual(["a2"]);
  });

  it("drops out of due, overdue and in-motion, but a booked meeting still counts", async () => {
    const snap = await loadMetricsSnapshot(fakeDb(tables()), "2026-12-01T00:00:00Z");
    const status = Object.fromEntries(snap.campaigns.map((c) => [c.id, c.status]));
    expect(status).toEqual({ c1: "active", c2: "paused", c3: "meeting_booked" });
  });

  it("is skipped by bulk launch with the reason", async () => {
    const t = tables();
    t.campaigns = [{ id: "d1", account_id: "a1", owner_id: "m1", status: "draft", review: { flags: [] }, review_flags_cleared: [], created_at: "2026-12-01", deleted_at: null }, { id: "d2", account_id: "a2", owner_id: "m1", status: "draft", review: { flags: [] }, review_flags_cleared: [], created_at: "2026-12-01", deleted_at: null }];
    t.steps = [{ campaign_id: "d1", due_date: "2027-01-04", deleted_at: null }, { campaign_id: "d2", due_date: "2027-01-04", deleted_at: null }];
    const plan = await planBulkLaunch(fakeDb(t), manager, ["a1", "a2"]);
    expect(plan.ready.map((i) => i.name)).toEqual(["Runs"]);
    expect(plan.skipped).toEqual([expect.objectContaining({ name: "Held Co", reason: "Its program is paused" })]);
  });
});

describe("status and mute", () => {
  const now = new Date("2026-12-28T10:00:00Z");
  it("wakes a mute by itself, but never a pause", () => {
    expect(effectiveStatus({ status: "muted", muted_until: "2026-12-29T00:00:00Z" }, now)).toBe("muted");
    expect(effectiveStatus({ status: "muted", muted_until: "2026-12-28T09:00:00Z" }, now)).toBe("active");
    expect(effectiveStatus({ status: "muted", muted_until: null }, now)).toBe("muted");
    expect(effectiveStatus({ status: "paused", muted_until: "2020-01-01T00:00:00Z" }, now)).toBe("paused");
  });
  it("snoozes to 08:00 India time, and 'until Monday' means the next Monday", () => {
    expect(snoozeUntil("1d", now)).toBe("2026-12-29T02:30:00.000Z");
    expect(snoozeUntil("forever", now)).toBeNull();
    // 28 Dec 2026 is a Monday, so "until Monday" is the following Monday, 4 Jan.
    expect(snoozeUntil("monday", now)).toBe("2027-01-04T02:30:00.000Z");
    expect(snoozeUntil("monday", new Date("2027-01-01T10:00:00Z"))).toBe("2027-01-04T02:30:00.000Z"); // from a Friday
  });
  it("labels each state in plain words", () => {
    expect(statusLabel({ status: "active", muted_until: null }, now)).toBe("Active");
    expect(statusLabel({ status: "muted", muted_until: "2027-01-04T02:30:00Z" }, now)).toMatch(/^Muted until Mon, 4 Jan|Muted until Mon 4 Jan/);
    expect(statusLabel({ status: "paused", muted_until: null, paused_at: "2026-12-20T05:00:00Z" }, now)).toMatch(/^Paused since/);
  });
});
