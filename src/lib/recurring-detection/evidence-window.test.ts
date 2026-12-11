import { describe, it, expect } from "vitest";
import { syncDayOf } from "@/lib/calendar";
import { evidenceAsOf, evidenceSince } from "./evidence-window";

/** The window every liveness read used before #401: 18 months back from the clock. */
function windowBefore401(now: Date): string {
  const cutoff = new Date(now);
  cutoff.setMonth(cutoff.getMonth() - 18);
  return cutoff.toISOString().slice(0, 10);
}

const INSTANTS = [
  "2026-10-04T09:00:00Z",
  // 00:30 and 02:30 in Israel, still the day before in UTC.
  "2026-10-04T21:30:00Z",
  "2026-06-04T23:30:00Z",
  "2026-08-31T09:00:00Z",
  "2026-12-31T22:30:00Z",
].map((iso) => new Date(iso));

describe("evidenceAsOf (#401)", () => {
  it("is now itself with no successful sync", () => {
    for (const now of INSTANTS) expect(evidenceAsOf(now, null)).toBe(now);
  });

  it("is now itself when the oldest sync ran today, or a clock ahead of ours puts it later", () => {
    for (const now of INSTANTS) {
      expect(evidenceAsOf(now, syncDayOf(now))).toBe(now);
      expect(evidenceAsOf(now, { israelDay: "2027-02-01" })).toBe(now);
    }
  });

  it("is the start of the sync day when the oldest sync is older than today", () => {
    expect(evidenceAsOf(new Date("2026-12-14T09:00:00Z"), { israelDay: "2026-11-30" })).toEqual(
      new Date("2026-11-30T00:00:00.000Z"),
    );
  });
});

describe("evidenceSince (#401)", () => {
  it("reads the same window as before when synced today", () => {
    for (const now of INSTANTS) {
      expect(evidenceSince(evidenceAsOf(now, syncDayOf(now)))).toBe(windowBefore401(now));
    }
  });

  it("starts 18 months before a stale sync day, whatever today is", () => {
    const syncDay = { israelDay: "2026-01-09" };
    const weekOn = evidenceSince(evidenceAsOf(new Date("2026-01-16T09:00:00Z"), syncDay));
    const monthsOn = evidenceSince(evidenceAsOf(new Date("2026-09-16T09:00:00Z"), syncDay));
    expect(monthsOn).toBe(weekOn);
    expect(monthsOn.slice(0, 7)).toBe("2024-07");
  });
});
