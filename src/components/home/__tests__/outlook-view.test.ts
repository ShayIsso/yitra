import { describe, it, expect } from "vitest";
import {
  closedVerdict,
  equationTerms,
  isMonthUnsynced,
  notSyncedYetLine,
  paceLine,
  syncedAsOf,
  type ActiveOutlook,
  type ClosedOutlook,
  type OutlookResponse,
} from "@/components/home/outlook-view";

// All figures invented.
function closed(over: Partial<ClosedOutlook> = {}): ClosedOutlook {
  return {
    state: "closed",
    income: 12000,
    expenses: 9000,
    net: 3000,
    target: null,
    overBy: null,
    asOf: "2026-11-10T08:00:00.000Z",
    stale: false,
    ...over,
  };
}

describe("closedVerdict", () => {
  it("says more came in than went out", () => {
    expect(closedVerdict(closed())).toEqual({ balance: "surplus", by: 3000, target: null });
  });

  it("says more went out than came in", () => {
    expect(closedVerdict(closed({ income: 8000, net: -1000 }))).toMatchObject({
      balance: "deficit",
      by: 1000,
    });
  });

  it("reads a month that nets to zero as even", () => {
    expect(closedVerdict(closed({ income: 9000, net: 0 })).balance).toBe("even");
  });

  it("reads a month with no income or expenses as empty, not even", () => {
    expect(closedVerdict(closed({ income: 0, expenses: 0, net: 0 })).balance).toBe("empty");
  });

  it("states the overage against the target", () => {
    expect(closedVerdict(closed({ target: 8000, overBy: 1000 })).target).toEqual({
      over: 1000,
    });
  });

  it("states the target the month stayed within", () => {
    expect(closedVerdict(closed({ target: 10000 })).target).toEqual({ within: 10000 });
  });
});

function active(over: Partial<ActiveOutlook> = {}): ActiveOutlook {
  return {
    state: "active",
    target: 8000,
    spent: 3100,
    dueRecurring: 900,
    dueCharges: [
      {
        id: "a",
        amount: 600,
        expectedDate: "2026-11-20",
        arrived: false,
        awaitingCategory: false,
        cadence: "monthly",
        late: false,
      },
      {
        id: "b",
        amount: 300,
        expectedDate: "2026-11-02",
        arrived: false,
        awaitingCategory: false,
        cadence: "monthly",
        late: true,
      },
    ],
    remaining: 4000,
    daysLeft: 19,
    perDay: 210.53,
    overBy: null,
    dataDay: 12,
    anySyncedThisMonth: true,
    projection: null,
    crossingDate: null,
    projectionBasis: null,
    asOf: "2026-11-12T06:00:00.000Z",
    stale: false,
    ...over,
  };
}

describe("paceLine", () => {
  const NOV = { year: 2026, month: 11 };

  it("spreads what is left over the days left", () => {
    expect(paceLine(active(), NOV)).toEqual({ kind: "per-day", perDay: 210.53, daysLeft: 19 });
  });

  it("spreads what is left over the days left when the data stops before today", () => {
    expect(paceLine(active({ dataDay: 5, stale: true }), NOV)).toMatchObject({
      kind: "per-day",
    });
  });

  it("says nothing of the month has synced instead of a per-day figure", () => {
    expect(
      paceLine(active({ dataDay: null, anySyncedThisMonth: false, stale: true }), NOV),
    ).toEqual({
      kind: "unsynced",
      text: "עוד לא סונכרנו תנועות מנובמבר",
    });
  });

  it("says only some accounts are unsynced when another institution synced this month", () => {
    expect(paceLine(active({ dataDay: null, stale: true }), NOV)).toEqual({
      kind: "unsynced",
      text: "חלק מהחשבונות עוד לא סונכרנו מנובמבר",
    });
  });

  it("keeps the over-target line when the month is over target, synced or not", () => {
    const over = { spent: 8500, remaining: -1400, overBy: 1400, perDay: 0 };
    expect(paceLine(active(over), NOV)).toEqual({ kind: "over" });
    expect(paceLine(active({ ...over, dataDay: null }), NOV)).toEqual({ kind: "over" });
  });
});

describe("equationTerms", () => {
  it("lays out target − spent − due = remaining from the returned figures", () => {
    expect(equationTerms(active())).toEqual([
      { term: "target", amount: 8000 },
      { term: "spent", amount: 3100 },
      { term: "due", amount: 900, count: 2, late: 1 },
      { term: "remaining", amount: 4000 },
    ]);
  });

  it("keeps an overspent month's negative remaining in the equation", () => {
    const over = active({ spent: 8500, remaining: -1400, overBy: 1400, perDay: 0 });
    expect(equationTerms(over).at(-1)).toEqual({ term: "remaining", amount: -1400 });
  });
});

describe("syncedAsOf", () => {
  it("reads when a month's figures were synced and whether that is stale", () => {
    expect(syncedAsOf(closed({ stale: true }))).toEqual({
      asOf: "2026-11-10T08:00:00.000Z",
      stale: true,
    });
  });

  it("has nothing before a first success", () => {
    expect(syncedAsOf({ state: "no-connection" })).toEqual({ asOf: null, stale: false });
    expect(syncedAsOf(null)).toEqual({ asOf: null, stale: false });
  });
});

describe("isMonthUnsynced (#375)", () => {
  // On the 5th; the oldest institution last synced on the 26th of last month.
  const reach = { dataDay: null, anySyncedThisMonth: false };
  const asOf = "2026-11-26T06:00:00.000Z";
  const noTarget: OutlookResponse = {
    state: "no-target",
    spent: 0,
    usualMonth: 7000,
    suggestedTarget: 7000,
    asOf,
    stale: true,
    ...reach,
  };
  const thin: OutlookResponse = { state: "thin-history", spent: 0, asOf, stale: true, ...reach };

  it("is true while nothing of the open month has synced, target or not", () => {
    expect(isMonthUnsynced(active({ ...reach, asOf, stale: true }))).toBe(true);
    expect(isMonthUnsynced(noTarget)).toBe(true);
    expect(isMonthUnsynced(thin)).toBe(true);
  });

  it("is true with rows a bank listed ahead: the flag, never the figures, decides", () => {
    expect(isMonthUnsynced({ ...thin, spent: 250 })).toBe(true);
  });

  it("is false once a fresher institution synced the month", () => {
    expect(isMonthUnsynced({ ...noTarget, anySyncedThisMonth: true })).toBe(false);
  });

  it("is false once the data reaches into the month", () => {
    expect(isMonthUnsynced({ ...thin, dataDay: 4, anySyncedThisMonth: true })).toBe(false);
    expect(isMonthUnsynced(active())).toBe(false);
  });

  it("is false for a closed month, a first-run state and no answer", () => {
    expect(isMonthUnsynced(closed())).toBe(false);
    expect(isMonthUnsynced({ state: "no-connection" })).toBe(false);
    expect(
      isMonthUnsynced({
        state: "first-sync",
        progress: { running: false, banksDone: 0, banksTotal: 1 },
      }),
    ).toBe(false);
    expect(isMonthUnsynced(null)).toBe(false);
  });
});

describe("notSyncedYetLine", () => {
  it("is the hero's own unsynced line", () => {
    const NOV = { year: 2026, month: 11 };
    const hero = paceLine(active({ dataDay: null, anySyncedThisMonth: false }), NOV);
    expect(hero).toEqual({ kind: "unsynced", text: notSyncedYetLine(NOV) });
    expect(notSyncedYetLine(NOV)).toBe("עוד לא סונכרנו תנועות מנובמבר");
  });
});
