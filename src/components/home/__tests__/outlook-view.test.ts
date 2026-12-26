import { describe, it, expect } from "vitest";
import {
  activeHeadline,
  closedVerdict,
  dueLine,
  equationTerms,
  isMonthUnsynced,
  notSyncedYetLine,
  paceLine,
  projectedOverLine,
  spentSoFar,
  syncedAsOf,
  type ActiveOutlook,
  type ClosedOutlook,
  type OutlookOf,
  type OutlookResponse,
} from "@/components/home/outlook-view";
import { forecastView, forecastWording, targetDistance } from "@/components/home/forecast-view";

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
    mayBeIncomplete: false,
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
        name: "Invented Gym",
        amount: 600,
        expectedDate: "2026-11-20",
        arrived: false,
        awaitingCategory: false,
        cadence: "monthly",
        late: false,
      },
      {
        id: "b",
        name: "Invented Phone",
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
    spentOverBy: null,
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

// Over an 8000 target with 900 still due: 500 spent past it already.
const OVERSPENT = { spent: 8500, remaining: -1400, overBy: 1400, spentOverBy: 500, perDay: 0 };
// Under it so far, 400 over once the 900 lands.
const HEADING_OVER = { spent: 7500, remaining: -400, overBy: 400, spentOverBy: null, perDay: 0 };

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
    expect(paceLine(active(OVERSPENT), NOV)).toEqual({ kind: "over" });
    expect(paceLine(active({ ...OVERSPENT, dataDay: null }), NOV)).toEqual({ kind: "over" });
  });

  it("speaks of an overage that hasn't happened yet as one to come", () => {
    expect(paceLine(active(HEADING_OVER), NOV)).toEqual({ kind: "heading-over" });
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

  it("ends an overspent month at the headline's overage, the charges still due left out", () => {
    expect(equationTerms(active(OVERSPENT))).toEqual([
      { term: "target", amount: 8000 },
      { term: "spent", amount: 8500 },
      { term: "remaining", amount: -500 },
    ]);
  });

  it("keeps the charges still due in the equation when only they take the month over", () => {
    expect(equationTerms(active(HEADING_OVER))).toEqual([
      { term: "target", amount: 8000 },
      { term: "spent", amount: 7500 },
      { term: "due", amount: 900, count: 2, late: 1 },
      { term: "remaining", amount: -400 },
    ]);
  });
});

describe("the hero over target (#442)", () => {
  const gym = { id: "a", name: "Invented Gym", amount: 600, status: "due" };
  const phone = { id: "b", name: "Invented Phone", amount: 300, status: "late" };

  it("states only what has already been spent past the target, synced or not", () => {
    const unsynced = { dataDay: null, anySyncedThisMonth: false };
    expect(activeHeadline(active(OVERSPENT))).toEqual({ kind: "over", overBy: 500 });
    expect(activeHeadline(active({ ...OVERSPENT, ...unsynced }))).toEqual({
      kind: "over",
      overBy: 500,
    });
  });

  it("never tells an overage of under a shekel as ₪0", () => {
    const over = active({ ...OVERSPENT, spent: 8000.3, spentOverBy: 0.3 });
    expect(activeHeadline(over)).toEqual({ kind: "over", overBy: 1 });
    expect(equationTerms(over).at(-1)).toEqual({ term: "remaining", amount: -1 });
    const heading = active({ ...HEADING_OVER, spent: 7100.3, remaining: -0.3, overBy: 0.3 });
    expect(activeHeadline(heading)).toEqual({ kind: "heading-over", overBy: 1 });
    expect(equationTerms(heading).at(-1)).toEqual({ term: "remaining", amount: -1 });
  });

  it("tells an overage that hasn't happened yet as one to come", () => {
    expect(activeHeadline(active(HEADING_OVER))).toEqual({ kind: "heading-over", overBy: 400 });
  });

  it("names the charges its overage leaves out, with their total", () => {
    expect(dueLine(active(OVERSPENT))).toEqual({
      included: false,
      total: 900,
      charges: [phone, gym],
      more: 0,
    });
  });

  it("names the charges an overage to come is made of", () => {
    expect(dueLine(active(HEADING_OVER))).toMatchObject({ included: true, charges: [phone, gym] });
  });

  it("names late charges first, then the largest, and folds the rest into a count", () => {
    const [a] = active().dueCharges;
    const rent = { ...a, id: "c", name: "Invented Rent", amount: 2000 };
    const stream = { ...a, id: "d", name: "Invented Stream", amount: 40, late: true };
    const o = active({ ...OVERSPENT, dueCharges: [a, rent, stream], dueRecurring: 2640 });
    expect(dueLine(o)).toEqual({
      included: false,
      total: 2640,
      charges: [
        { id: "d", name: "Invented Stream", amount: 40, status: "late" },
        { id: "c", name: "Invented Rent", amount: 2000, status: "due" },
      ],
      more: 1,
    });
  });

  it("tells a charge that posted without a category from one still to come", () => {
    const [a] = active().dueCharges;
    const o = active({ ...OVERSPENT, dueCharges: [{ ...a, awaitingCategory: true }] });
    expect(dueLine(o)?.charges).toEqual([{ ...gym, status: "awaiting-category" }]);
  });

  it("has no line under the target or with nothing still due", () => {
    expect(dueLine(active())).toBeNull();
    expect(dueLine(active({ ...OVERSPENT, dueCharges: [], dueRecurring: 0 }))).toBeNull();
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
    usualMonth: 9500,
    suggestedTarget: 9500,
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

describe("spentSoFar (#375)", () => {
  // All figures invented. The 5th of December; nothing of it synced, or synced on the 4th.
  const DEC = { year: 2026, month: 12 };
  const unsynced = { dataDay: null, anySyncedThisMonth: false };
  const synced = { dataDay: 4, anySyncedThisMonth: true };
  const noTarget = (over: Partial<OutlookOf<"no-target">>): OutlookOf<"no-target"> => ({
    state: "no-target",
    spent: 0,
    usualMonth: 9500,
    suggestedTarget: 9500,
    asOf: "2026-12-04T06:00:00.000Z",
    stale: false,
    ...synced,
    ...over,
  });
  const thin = (over: Partial<OutlookOf<"thin-history">>): OutlookOf<"thin-history"> => ({
    state: "thin-history",
    spent: 0,
    asOf: "2026-12-04T06:00:00.000Z",
    stale: false,
    ...synced,
    ...over,
  });

  it("is the spent figure once the month has synced, ₪0 included", () => {
    expect(spentSoFar(noTarget({}), DEC)).toEqual({ kind: "spent", amount: 0 });
    expect(spentSoFar(thin({ spent: 850 }), DEC)).toEqual({ kind: "spent", amount: 850 });
  });

  it("is the figure while only some accounts have synced the month", () => {
    expect(spentSoFar(thin({ dataDay: null, spent: 400 }), DEC)).toEqual({
      kind: "spent",
      amount: 400,
    });
  });

  it("is the hero's not-synced line while nothing of the month has synced", () => {
    const line = { kind: "unsynced", text: notSyncedYetLine(DEC) };
    expect(spentSoFar(noTarget(unsynced), DEC)).toEqual(line);
    expect(spentSoFar(thin(unsynced), DEC)).toEqual(line);
  });

  it("hides rows a bank listed ahead too: the flag decides, not the figure", () => {
    expect(spentSoFar(thin({ ...unsynced, spent: 250 }), DEC)).toMatchObject({
      kind: "unsynced",
    });
  });
});

describe("the active hero on an unsynced month (#391)", () => {
  // All figures invented. The 5th of December, a 5000 target: synced on the 4th,
  // or the oldest institution last synced on November 28 with one installment
  // a bank listed ahead (250).
  const DEC = { year: 2026, month: 12 };
  const charge = {
    id: "c",
    name: "Invented Bill",
    amount: 900,
    expectedDate: "2026-12-20",
    arrived: false,
    awaitingCategory: false,
    cadence: "monthly" as const,
    late: false,
  };
  const within = {
    target: 5000,
    spent: 250,
    dueRecurring: 900,
    dueCharges: [charge],
    remaining: 3850,
    perDay: 142.59,
    daysLeft: 27,
    overBy: null,
  };
  // The charges still due alone exceed the target.
  const over = {
    ...within,
    dueRecurring: 5400,
    dueCharges: [{ ...charge, amount: 5400 }],
    remaining: -650,
    perDay: 0,
    overBy: 650,
  };
  const synced = {
    dataDay: 4,
    anySyncedThisMonth: true,
    asOf: "2026-12-04T06:00:00.000Z",
    stale: false,
  };
  const partly = {
    dataDay: null,
    anySyncedThisMonth: true,
    asOf: "2026-11-28T06:00:00.000Z",
    stale: true,
  };
  const unsynced = { ...partly, anySyncedThisMonth: false };

  describe("activeHeadline", () => {
    it("is what is left of the target once the month has synced", () => {
      expect(activeHeadline(active({ ...within, ...synced }))).toEqual({
        kind: "remaining",
        amount: 3850,
      });
    });

    it("keeps the figure while only some accounts have synced the month", () => {
      expect(activeHeadline(active({ ...within, ...partly }))).toEqual({
        kind: "remaining",
        amount: 3850,
      });
    });

    it("has no figure while nothing of the month has synced, rows listed ahead included", () => {
      const o = active({ ...within, ...unsynced });
      expect(activeHeadline(o)).toEqual({ kind: "unsynced" });
      expect(paceLine(o, DEC)).toEqual({ kind: "unsynced", text: notSyncedYetLine(DEC) });
    });

    it("is the overage to come when the charges still due exceed the target, synced or not", () => {
      for (const reach of [synced, partly, unsynced]) {
        expect(activeHeadline(active({ ...over, ...reach }))).toEqual({
          kind: "heading-over",
          overBy: 650,
        });
      }
    });
  });

  describe("equationTerms", () => {
    const figures = [
      { term: "target", amount: 5000 },
      { term: "spent", amount: 250 },
      { term: "due", amount: 900, count: 1, late: 0 },
      { term: "remaining", amount: 3850 },
    ];

    it("lays out every figure once the month has synced", () => {
      expect(equationTerms(active({ ...within, ...synced }))).toEqual(figures);
    });

    it("lays out every figure while only some accounts have synced the month", () => {
      expect(equationTerms(active({ ...within, ...partly }))).toEqual(figures);
    });

    it("keeps the target and the charges still due but no spent or remaining figure while nothing has synced", () => {
      expect(equationTerms(active({ ...within, ...unsynced }))).toEqual([
        { term: "target", amount: 5000 },
        { term: "spent", unsynced: true },
        { term: "due", amount: 900, count: 1, late: 0 },
        { term: "remaining", unsynced: true },
      ]);
    });

    it("lays out every figure over target, synced or not", () => {
      for (const reach of [synced, partly, unsynced]) {
        expect(equationTerms(active({ ...over, ...reach }))).toEqual([
          { term: "target", amount: 5000 },
          { term: "spent", amount: 250 },
          { term: "due", amount: 5400, count: 1, late: 0 },
          { term: "remaining", amount: -650 },
        ]);
      }
    });
  });
});

describe("projectedOverLine (#378)", () => {
  // All figures invented. The 21st of November, synced through the 20th: 2500
  // spent, 700 still due on the 24th, 1800 left of the target; this month's
  // pace (300 a day) lands the month on 6200, 1200 over, crossing on the 27th.
  const NOV = { year: 2026, month: 11 };
  const TARGET = 5000;
  const projectedOver = {
    target: TARGET,
    spent: 2500,
    dueRecurring: 700,
    dueCharges: [
      {
        id: "c",
        name: "Invented Bill",
        amount: 700,
        expectedDate: "2026-11-24",
        arrived: false,
        awaitingCategory: false,
        cadence: "monthly" as const,
        late: false,
      },
    ],
    remaining: 1800,
    daysLeft: 10,
    perDay: 180,
    overBy: null,
    dataDay: 20,
    anySyncedThisMonth: true,
    projection: {
      total: 6200,
      actual: Array.from({ length: 20 }, (_, i) => (i + 1) * 125),
      projected: Array.from({ length: 11 }, (_, i) => 2500 + i * 300 + (i >= 4 ? 700 : 0)),
    },
    crossingDate: "2026-11-27",
    projectionBasis: "this-month-pace" as const,
    asOf: "2026-11-20T06:00:00.000Z",
    stale: false,
  };

  it("says the figure leaves out spending to come, and where this month's pace lands it", () => {
    expect(projectedOverLine(active(projectedOver), NOV)).toEqual({
      excludes: "לא כולל הוצאות שוטפות שעוד יבואו",
      basis: "בקצב הזה",
      amount: 1200,
      words: "מעל היעד",
    });
  });

  it("names the usual month as the basis when history is the projection", () => {
    expect(
      projectedOverLine(active({ ...projectedOver, projectionBasis: "usual-month" }), NOV),
    ).toMatchObject({ basis: "לפי החודש הרגיל שלך", amount: 1200 });
  });

  it("states the distance the forecast states, on either basis", () => {
    for (const projectionBasis of ["this-month-pace", "usual-month"] as const) {
      const o = active({ ...projectedOver, projectionBasis });
      const view = forecastView(o, NOV)!;
      expect(projectedOverLine(o, NOV)).toMatchObject({
        basis: forecastWording(view).basisPhrase,
        amount: targetDistance(view).amount,
        words: targetDistance(view).words,
      });
    }
  });

  it("has no line when the month lands under the target", () => {
    const under = {
      ...projectedOver.projection,
      total: 4600,
      projected: Array.from({ length: 11 }, (_, i) => 2500 + i * 140 + (i >= 4 ? 700 : 0)),
    };
    expect(
      projectedOverLine(active({ ...projectedOver, projection: under, crossingDate: null }), NOV),
    ).toBeNull();
  });

  it("has no line when the month lands on the target", () => {
    const on = {
      ...projectedOver.projection,
      total: TARGET,
      projected: Array.from({ length: 11 }, (_, i) => 2500 + i * 180 + (i >= 4 ? 700 : 0)),
    };
    expect(
      projectedOverLine(active({ ...projectedOver, projection: on, crossingDate: null }), NOV),
    ).toBeNull();
  });

  it("has no line once the month is over target: the overage is the figure", () => {
    expect(
      projectedOverLine(
        active({
          ...projectedOver,
          spent: 4500,
          remaining: -200,
          perDay: 0,
          overBy: 200,
          projection: {
            total: 8200,
            actual: Array.from({ length: 20 }, (_, i) => (i + 1) * 225),
            projected: Array.from({ length: 11 }, (_, i) => 4500 + i * 300 + (i >= 4 ? 700 : 0)),
          },
          crossingDate: null,
        }),
        NOV,
      ),
    ).toBeNull();
  });

  it("has no line without a projection", () => {
    expect(
      projectedOverLine(
        active({ ...projectedOver, projection: null, crossingDate: null, projectionBasis: null }),
        NOV,
      ),
    ).toBeNull();
  });

  // The 28th of October is the oldest institution's last sync: no data day.
  const fromDayOne = {
    total: 6200,
    actual: [],
    projected: Array.from(
      { length: 30 },
      (_, i) => 2500 + Math.max(0, i - 19) * 300 + (i >= 23 ? 700 : 0),
    ),
  };
  const notThisMonth = {
    dataDay: null,
    projection: fromDayOne,
    projectionBasis: "usual-month" as const,
    asOf: "2026-10-28T06:00:00.000Z",
    stale: true,
  };

  it("has no line on an unsynced month, though its forecast lands over the target", () => {
    expect(
      projectedOverLine(
        active({ ...projectedOver, ...notThisMonth, anySyncedThisMonth: false }),
        NOV,
      ),
    ).toBeNull();
  });

  it("qualifies the figure while only some accounts have synced the month", () => {
    expect(
      projectedOverLine(
        active({ ...projectedOver, ...notThisMonth, anySyncedThisMonth: true }),
        NOV,
      ),
    ).toMatchObject({ basis: "לפי החודש הרגיל שלך", amount: 1200 });
  });
});
