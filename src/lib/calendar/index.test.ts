import { describe, it, expect } from "vitest";
import {
  dayAtUtcMidnight,
  israelCalendarDay,
  israelDayAtUtcMidnight,
  isUnsyncedReach,
  monthDataDay,
  monthDataReach,
  monthFullySynced,
} from "@/lib/calendar";

describe("israelCalendarDay", () => {
  it("is already the next day in Israel while UTC is still on the previous one", () => {
    expect(israelCalendarDay(new Date("2026-05-31T22:30:00Z"))).toBe("2026-06-01");
  });

  it("follows Israel's winter offset too", () => {
    expect(israelCalendarDay(new Date("2026-12-31T21:59:00Z"))).toBe("2026-12-31");
    expect(israelCalendarDay(new Date("2026-12-31T22:00:00Z"))).toBe("2027-01-01");
  });
});

describe("dayAtUtcMidnight", () => {
  it("is the calendar day's UTC midnight", () => {
    expect(dayAtUtcMidnight("2026-12-07").toISOString()).toBe("2026-12-07T00:00:00.000Z");
  });
});

describe("israelDayAtUtcMidnight", () => {
  it("is the new Israel day at 00:30 on the summer offset, while UTC is still on the previous one", () => {
    expect(israelDayAtUtcMidnight(new Date("2026-07-05T21:30:00Z")).toISOString()).toBe(
      "2026-07-06T00:00:00.000Z",
    );
  });

  it("is the new Israel day at 00:30 on the winter offset", () => {
    expect(israelDayAtUtcMidnight(new Date("2026-12-05T22:30:00Z")).toISOString()).toBe(
      "2026-12-06T00:00:00.000Z",
    );
  });

  it("is the same day late in the Israel evening", () => {
    expect(israelDayAtUtcMidnight(new Date("2026-12-05T21:30:00Z")).toISOString()).toBe(
      "2026-12-05T00:00:00.000Z",
    );
  });
});

describe("monthFullySynced", () => {
  const september = { year: 2026, month: 9 };

  it("is false with no successful sync at all", () => {
    expect(monthFullySynced(null, september)).toBe(false);
  });

  it("is false while the oldest sync falls before the month's last day", () => {
    expect(monthFullySynced(new Date("2026-09-27T07:00:00Z"), september)).toBe(false);
  });

  it("is false on the month's last day itself, late in the evening", () => {
    expect(monthFullySynced(new Date("2026-09-30T20:30:00Z"), september)).toBe(false);
  });

  it("is true once the oldest sync falls after the month's last day", () => {
    expect(monthFullySynced(new Date("2026-10-02T07:00:00Z"), september)).toBe(true);
  });

  it("reads the Israel day: 00:30 on the 1st covers the month while UTC is still on its last day", () => {
    expect(monthFullySynced(new Date("2026-09-30T21:30:00Z"), september)).toBe(true);
  });

  it("is false when the oldest sync predates the month entirely", () => {
    expect(monthFullySynced(new Date("2026-08-27T07:00:00Z"), september)).toBe(false);
  });

  it("ends a 31-day month on the 31st", () => {
    const august = { year: 2026, month: 8 };
    expect(monthFullySynced(new Date("2026-08-31T07:00:00Z"), august)).toBe(false);
    expect(monthFullySynced(new Date("2026-08-31T21:30:00Z"), august)).toBe(true);
  });

  it("ends a 28-day February on the 28th, on Israel's winter offset", () => {
    const february = { year: 2026, month: 2 };
    expect(monthFullySynced(new Date("2026-02-28T19:00:00Z"), february)).toBe(false);
    expect(monthFullySynced(new Date("2026-02-28T22:30:00Z"), february)).toBe(true);
  });

  it("rolls December over into January of the next year", () => {
    const december = { year: 2026, month: 12 };
    expect(monthFullySynced(new Date("2026-12-31T21:59:00Z"), december)).toBe(false);
    expect(monthFullySynced(new Date("2026-12-31T22:30:00Z"), december)).toBe(true);
  });
});

describe("monthDataDay", () => {
  const DECEMBER = { year: 2026, month: 12 };

  it("is the day of the month the oldest sync reaches", () => {
    expect(monthDataDay(DECEMBER, "2026-12-14", { israelDay: "2026-12-04" })).toBe(4);
  });

  it("is today when the sync is today", () => {
    expect(monthDataDay(DECEMBER, "2026-12-14", { israelDay: "2026-12-14" })).toBe(14);
  });

  it("is capped at today when the sync's day is ahead of it", () => {
    expect(monthDataDay(DECEMBER, "2026-12-14", { israelDay: "2026-12-16" })).toBe(14);
  });

  it("is null when the sync predates the month's first day", () => {
    expect(monthDataDay(DECEMBER, "2026-12-14", { israelDay: "2026-11-28" })).toBeNull();
  });

  it("is the month's last day once the sync is past its end", () => {
    expect(monthDataDay({ year: 2026, month: 11 }, "2026-12-14", { israelDay: "2026-12-04" })).toBe(
      30,
    );
  });

  it("is null with no successful sync", () => {
    expect(monthDataDay(DECEMBER, "2026-12-14", null)).toBeNull();
  });
});

describe("monthDataReach and isUnsyncedReach", () => {
  const DECEMBER = { year: 2026, month: 12 };
  const at = (day: string) => new Date(`${day}T09:00:00Z`);

  it("is unsynced when every institution last synced before the month began", () => {
    const reach = monthDataReach(DECEMBER, "2026-12-06", at("2026-11-27"), at("2026-11-28"));
    expect(reach).toEqual({ dataDay: null, anySyncedThisMonth: false });
    expect(isUnsyncedReach(reach)).toBe(true);
  });

  it("is partly synced, so not unsynced, when a fresher institution synced this month", () => {
    const reach = monthDataReach(DECEMBER, "2026-12-06", at("2026-11-27"), at("2026-12-04"));
    expect(reach).toEqual({ dataDay: null, anySyncedThisMonth: true });
    expect(isUnsyncedReach(reach)).toBe(false);
  });

  it("is not unsynced once every institution has synced in the month", () => {
    const reach = monthDataReach(DECEMBER, "2026-12-06", at("2026-12-02"), at("2026-12-04"));
    expect(reach).toEqual({ dataDay: 2, anySyncedThisMonth: true });
    expect(isUnsyncedReach(reach)).toBe(false);
  });
});
