import { describe, it, expect } from "vitest";
import { monthOutlook, type MonthOutlookInput } from "@/lib/budgets";
import { outlookInput } from "./recurring-world";

const TARGET = 5000;

/** All figures invented. September 2026 has 30 days; Israel is on UTC+3 then. */
function september(over: Partial<MonthOutlookInput> = {}): MonthOutlookInput {
  return outlookInput({
    month: { year: 2026, month: 9 },
    today: "2026-10-02",
    now: new Date("2026-10-02T09:00:00Z"),
    target: TARGET,
    rows: [],
    recurring: [],
    history: [],
    historyCompleteSince: "2025-09-01",
    lastSuccessfulSyncAt: new Date("2026-10-02T06:00:00Z"),
    freshestSuccessfulSyncAt: new Date("2026-10-02T06:00:00Z"),
    credentialCount: 2,
    sync: { running: false, banksDone: 0 },
    ...over,
  });
}

describe("monthOutlook — a closed month that may be incomplete", () => {
  it("may be incomplete while the oldest institution last synced on the 27th", () => {
    const outlook = monthOutlook(
      september({ lastSuccessfulSyncAt: new Date("2026-09-27T07:00:00Z") }),
    );
    expect(outlook).toMatchObject({ state: "closed", mayBeIncomplete: true });
  });

  it("is complete once the oldest institution synced on the 2nd of the next month", () => {
    expect(monthOutlook(september())).toMatchObject({ state: "closed", mayBeIncomplete: false });
  });

  it("is complete after a sync at 00:30 Israel time on the 1st, still the 30th in UTC", () => {
    const outlook = monthOutlook(
      september({ lastSuccessfulSyncAt: new Date("2026-09-30T21:30:00Z") }),
    );
    expect(outlook).toMatchObject({ state: "closed", mayBeIncomplete: false });
  });

  it("may be incomplete after a sync late on the month's last day, Israel time", () => {
    const outlook = monthOutlook(
      september({ lastSuccessfulSyncAt: new Date("2026-09-30T20:30:00Z") }),
    );
    expect(outlook).toMatchObject({ state: "closed", mayBeIncomplete: true });
  });

  it("follows the oldest institution, not the freshest", () => {
    const outlook = monthOutlook(
      september({
        lastSuccessfulSyncAt: new Date("2026-09-27T07:00:00Z"),
        freshestSuccessfulSyncAt: new Date("2026-10-02T06:00:00Z"),
      }),
    );
    expect(outlook).toMatchObject({ state: "closed", mayBeIncomplete: true });
  });

  it("is never closed with no successful sync at all: the first sync's progress shows instead", () => {
    const outlook = monthOutlook(
      september({ lastSuccessfulSyncAt: null, freshestSuccessfulSyncAt: null }),
    );
    expect(outlook.state).toBe("first-sync");
  });
});
