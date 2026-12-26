import { describe, it, expect } from "vitest";
import {
  monthOutlook,
  type MonthOutlook,
  type MonthOutlookInput,
  type OutlookRecurringCharge,
  type OutlookRow,
} from "@/lib/budgets";
import { outlookInput } from "./recurring-world";

/** All figures and names invented. */
const history = (expenses: number) => [
  { month: { year: 2026, month: 3 }, expenses },
  { month: { year: 2026, month: 4 }, expenses },
  { month: { year: 2026, month: 5 }, expenses },
];

function input(over: Partial<MonthOutlookInput> = {}): MonthOutlookInput {
  return outlookInput({
    month: { year: 2026, month: 6 },
    today: "2026-06-16",
    now: new Date("2026-06-16T09:00:00Z"),
    target: 8000,
    rows: [],
    recurring: [],
    history: history(4200),
    historyCompleteSince: "2025-06-01",
    lastSuccessfulSyncAt: new Date("2026-06-10T06:00:00Z"),
    freshestSuccessfulSyncAt: new Date("2026-06-10T06:00:00Z"),
    credentialCount: 1,
    sync: { running: false, banksDone: 0 },
    ...over,
  });
}

let nextId = 0;
function spend(date: string, amount: number): OutlookRow {
  nextId += 1;
  return {
    id: `row-${nextId}`,
    date,
    description: `חנות לדוגמה ${nextId}`,
    chargedAmount: -amount,
    categoryId: "groceries",
    categoryType: "expense",
    reconciliationRole: null,
  };
}

function monthly(expectedDate: string, amount: number): OutlookRecurringCharge {
  nextId += 1;
  return {
    id: `series-${nextId}`,
    name: "Invented Bill",
    amount,
    expectedDate,
    arrived: false,
    awaitingCategory: false,
    cadence: "monthly",
  };
}

const active = (outlook: MonthOutlook) => {
  if (outlook.state !== "active") throw new Error(`expected active, got ${outlook.state}`);
  return outlook;
};

describe("monthOutlook — the data day", () => {
  it("is the Israel calendar day of the last successful sync", () => {
    expect(active(monthOutlook(input())).dataDay).toBe(10);
  });

  it("caps a sync later than today at today", () => {
    const outlook = monthOutlook(input({ lastSuccessfulSyncAt: new Date("2026-06-18T06:00:00Z") }));
    expect(active(outlook).dataDay).toBe(16);
  });

  it("is day 1 for a sync on the month's first day in Israel, still May 31 in UTC", () => {
    const outlook = monthOutlook(input({ lastSuccessfulSyncAt: new Date("2026-05-31T22:30:00Z") }));
    expect(active(outlook).dataDay).toBe(1);
  });

  it("is none when the sync predates the month's first day in Israel", () => {
    const outlook = monthOutlook(input({ lastSuccessfulSyncAt: new Date("2026-05-31T20:30:00Z") }));
    expect(active(outlook).dataDay).toBeNull();
  });
});

describe("monthOutlook — a due charge is late only once the data covers its date (#400)", () => {
  const lateOf = (outlook: MonthOutlook) =>
    active(outlook).dueCharges.map((c) => [c.expectedDate, c.late]);

  it("marks a charge due before the oldest sync's day late, and one due after it only due", () => {
    const outlook = monthOutlook(
      input({ recurring: [monthly("2026-06-08", 200), monthly("2026-06-14", 100)] }),
    );
    expect(lateOf(outlook)).toEqual([
      ["2026-06-08", true],
      ["2026-06-14", false],
    ]);
    expect(active(outlook).dueRecurring).toBe(300);
  });

  it("counts a sync at 00:30 in Israel as that Israel day, not the UTC one", () => {
    const syncedAt = new Date("2026-06-08T21:30:00Z");
    const outlook = monthOutlook(
      input({
        lastSuccessfulSyncAt: syncedAt,
        freshestSuccessfulSyncAt: syncedAt,
        recurring: [monthly("2026-06-08", 200), monthly("2026-06-09", 100)],
      }),
    );
    expect(lateOf(outlook)).toEqual([
      ["2026-06-08", true],
      ["2026-06-09", false],
    ]);
  });

  it("marks nothing late while the oldest sync predates the month", () => {
    const may26 = new Date("2026-05-26T06:00:00Z");
    const outlook = monthOutlook(
      input({
        lastSuccessfulSyncAt: may26,
        freshestSuccessfulSyncAt: may26,
        recurring: [monthly("2026-06-01", 200), monthly("2026-06-08", 100)],
      }),
    );
    expect(lateOf(outlook)).toEqual([
      ["2026-06-01", false],
      ["2026-06-08", false],
    ]);
    expect(active(outlook).dueRecurring).toBe(300);
  });
});

describe("monthOutlook — the data day without a target (#375)", () => {
  // Today is June 5. The oldest institution last synced on May 26.
  const may26 = new Date("2026-05-26T06:00:00Z");
  const june5 = (over: Partial<MonthOutlookInput>) =>
    monthOutlook(
      input({
        today: "2026-06-05",
        now: new Date("2026-06-05T09:00:00Z"),
        target: null,
        ...over,
      }),
    );
  const thin = { history: [], historyCompleteSince: "2026-05-20" };

  it.each([
    ["no-target", {}],
    ["thin-history", thin],
  ] as const)("%s: none synced this month, an installment listed ahead or not", (state, over) => {
    const outlook = june5({
      ...over,
      lastSuccessfulSyncAt: may26,
      freshestSuccessfulSyncAt: may26,
      rows: [spend("2026-06-02", 250)],
    });
    expect(outlook).toMatchObject({
      state,
      spent: 250,
      dataDay: null,
      anySyncedThisMonth: false,
    });
  });

  it.each([
    ["no-target", {}],
    ["thin-history", thin],
  ] as const)("%s: a fresher institution synced this month", (state, over) => {
    const outlook = june5({
      ...over,
      lastSuccessfulSyncAt: may26,
      freshestSuccessfulSyncAt: new Date("2026-06-04T06:00:00Z"),
    });
    expect(outlook).toMatchObject({ state, dataDay: null, anySyncedThisMonth: true });
  });

  it.each([
    ["no-target", {}],
    ["thin-history", thin],
  ] as const)("%s: the data day is the oldest institution's sync day", (state, over) => {
    const outlook = june5({
      ...over,
      lastSuccessfulSyncAt: new Date("2026-06-04T06:00:00Z"),
      freshestSuccessfulSyncAt: new Date("2026-06-05T06:00:00Z"),
    });
    expect(outlook).toMatchObject({ state, dataDay: 4, anySyncedThisMonth: true });
  });

  it("agrees with the active state on the same syncs", () => {
    const syncs = {
      lastSuccessfulSyncAt: may26,
      freshestSuccessfulSyncAt: new Date("2026-06-04T06:00:00Z"),
    };
    const { dataDay, anySyncedThisMonth } = active(june5({ ...syncs, target: 5000 }));
    expect(june5(syncs)).toMatchObject({ dataDay, anySyncedThisMonth });
    expect(june5({ ...syncs, ...thin })).toMatchObject({ dataDay, anySyncedThisMonth });
  });
});

describe("monthOutlook — the sync is older than the month (example 1)", () => {
  // Target 8,000; usual month 9,300, of which 3,100 is monthly recurring. Synced on
  // June 28, today is July 3: nothing from July has been imported.
  const july = () =>
    active(
      monthOutlook(
        input({
          month: { year: 2026, month: 7 },
          today: "2026-07-03",
          now: new Date("2026-07-03T09:00:00Z"),
          history: [
            { month: { year: 2026, month: 4 }, expenses: 9300 },
            { month: { year: 2026, month: 5 }, expenses: 9300 },
            { month: { year: 2026, month: 6 }, expenses: 9300 },
          ],
          lastSuccessfulSyncAt: new Date("2026-06-28T06:00:00Z"),
          recurring: [
            monthly("2026-07-05", 2000),
            monthly("2026-07-10", 600),
            monthly("2026-07-20", 500),
          ],
        }),
      ),
    );

  it("has no data day and an empty actual series", () => {
    const outlook = july();
    expect(outlook.dataDay).toBeNull();
    expect(outlook.projection?.actual).toEqual([]);
  });

  it("projects the usual month, on the usual-month basis", () => {
    const outlook = july();
    expect(outlook.projectionBasis).toBe("usual-month");
    expect(outlook.projection?.total).toBe(9300);
  });

  it("projects every day of the month, day 1 holding one day of the usual rate", () => {
    // (9,300 − 3,100) ÷ 31 = 200 a day.
    const projected = july().projection!.projected;
    expect(projected).toHaveLength(31);
    expect(projected.slice(0, 5)).toEqual([200, 400, 600, 800, 3000]);
  });

  it("keeps remaining, per day and recurring still due as they were", () => {
    expect(july()).toMatchObject({
      spent: 0,
      dueRecurring: 3100,
      remaining: 4900,
      daysLeft: 29,
      perDay: 168.97,
      stale: true,
    });
  });

  it("states a crossing on the first day the projection exceeds the target", () => {
    // 200 a day + 3,100 due: 7,900 on the 24th, 8,100 on the 25th.
    expect(july().crossingDate).toBe("2026-07-25");
  });

  it("lands a charge late since last month on day 1", () => {
    const outlook = active(
      monthOutlook(
        input({
          month: { year: 2026, month: 7 },
          today: "2026-07-03",
          now: new Date("2026-07-03T09:00:00Z"),
          history: history(3100),
          lastSuccessfulSyncAt: new Date("2026-06-28T06:00:00Z"),
          recurring: [monthly("2026-06-27", 500)],
        }),
      ),
    );
    // (3,100 − 500) ÷ 31 a day from day 1, plus the 500 owed since June 27 on day 1.
    expect(outlook.projection?.projected[0]).toBe(583.87);
  });
});

describe("monthOutlook — stale mid-month (example 2)", () => {
  // Synced on the 10th, today is the 16th. Usual month 4,200 → 140 a day.
  const rows = [spend("2026-06-02", 1050), spend("2026-06-09", 1050)];

  it("spreads this month's pace over the 10 days with data, at the day-10 history weight", () => {
    // Pace 2,100 ÷ 10 = 210 a day (not ÷ 16). Weight 1 − 10/14 = 2/7:
    // 2/7 × 140 + 5/7 × 210 = 190 a day over the 20 days after the 10th.
    const outlook = active(monthOutlook(input({ rows })));
    expect(outlook.projection?.total).toBe(5900);
    expect(outlook.projectionBasis).toBe("this-month-pace");
  });

  it("draws the actual series through the data day and starts the projection there", () => {
    const outlook = active(monthOutlook(input({ rows })));
    expect(outlook.dataDay).toBe(10);
    expect(outlook.projection?.actual).toHaveLength(10);
    expect(outlook.projection?.actual[9]).toBe(2100);
    expect(outlook.projection?.projected).toHaveLength(21);
    expect(outlook.projection?.projected.slice(0, 3)).toEqual([2100, 2290, 2480]);
  });

  it("keeps remaining, per day, recurring still due and the stale flag as they were", () => {
    const outlook = active(monthOutlook(input({ rows, recurring: [monthly("2026-06-12", 300)] })));
    expect(outlook).toMatchObject({
      spent: 2100,
      dueRecurring: 300,
      remaining: 5600,
      daysLeft: 15,
      perDay: 373.33,
      stale: true,
      dueCharges: [{ expectedDate: "2026-06-12", late: false }],
    });
  });

  it("lands a charge expected on an unsynced day on its own date, and an earlier one the day after the data day", () => {
    const outlook = active(
      monthOutlook(
        input({
          rows,
          recurring: [monthly("2026-06-08", 400), monthly("2026-06-12", 300)],
        }),
      ),
    );
    // History sheds the 700 of monthly series: 3,500 ÷ 30 a day, weighted 2/7, plus
    // 5/7 × 210 of pace = 183.33 a day. The 400 owed since the 8th lands on the
    // 11th, the 300 on the 12th.
    expect(outlook.projection?.projected.slice(0, 3)).toEqual([2100, 2683.33, 3166.67]);
  });

  it("covers a row dated after the data day with the projected rate, never adding it on top", () => {
    // A fresher institution's 500 on the 14th: in spent, and the rate already stands for that day.
    const later = spend("2026-06-14", 500);
    const outlook = active(monthOutlook(input({ rows: [...rows, later] })));
    const { actual, projected, total } = outlook.projection!;
    expect(outlook.spent).toBe(2600);
    expect(projected[0]).toBe(actual[9]);
    expect(projected[4] - projected[3]).toBeCloseTo(190, 2);
    expect(total).toBe(5900);
  });

  it("floors the projected path at what is already spent by each day", () => {
    // 3,000 on the 14th outruns the model (2,860 by then): the path holds at what
    // is known until the model passes it, and the month still ends on the model.
    const later = spend("2026-06-14", 3000);
    const projected = active(monthOutlook(input({ rows: [...rows, later] }))).projection!.projected;
    expect(projected.slice(3, 6)).toEqual([2670, 5100, 5100]);
    expect(projected.at(-1)).toBe(5900);
  });

  it("lands a series that posted after the data day as due, its posting floored rather than added", () => {
    const posting = spend("2026-06-14", 300);
    const series = { ...monthly("2026-06-14", 300), arrived: true, postingIds: [posting.id] };
    const outlook = active(monthOutlook(input({ rows: [...rows, posting], recurring: [series] })));
    // As of the 10th the series had not arrived: pace 2,100 ÷ 10, history sheds
    // it, 2/7 × 3,900 ÷ 30 + 5/7 × 210 = 187.14 a day, and the 300 lands on the 14th once.
    const rate = (2 / 7) * 130 + 150;
    expect(outlook).toMatchObject({ spent: 2400, dueRecurring: 0 });
    expect(outlook.projection?.projected[4]).toBeCloseTo(2100 + 4 * rate + 300, 1);
    expect(outlook.projection?.total).toBeCloseTo(2100 + 20 * rate + 300, 1);
  });

  it("can state a crossing on a day that has already passed, unsynced", () => {
    const outlook = active(monthOutlook(input({ rows, target: 2700 })));
    // 2,100 + 190 a day: 2,670 on the 13th, 2,860 on the 14th.
    expect(outlook.crossingDate).toBe("2026-06-14");
  });
});

describe("monthOutlook — recurring postings around a stale data day", () => {
  // Synced on the 10th, today is the 16th; 2,100 of variable spend through the 10th.
  const variable = [spend("2026-06-02", 1050), spend("2026-06-09", 1050)];
  const categorized = (id: string, date: string, chargedAmount: number): OutlookRow => ({
    id,
    date,
    description: "ספק לדוגמה",
    chargedAmount,
    categoryId: "utilities",
    categoryType: "expense",
    reconciliationRole: null,
  });
  const series = (amount: number, postingIds?: string[]): OutlookRecurringCharge => ({
    id: "series-utility",
    name: "Invented Bill",
    amount,
    expectedDate: "2026-06-05",
    arrived: postingIds !== undefined,
    awaitingCategory: false,
    cadence: "monthly",
    ...(postingIds ? { postingIds } : {}),
  });

  it("keeps a posting reversed after the data day out of the pace, projecting as if it never posted", () => {
    // 300 posted on the 5th, its reversal credit dated the 12th (after the data day).
    const debit = categorized("utility-5", "2026-06-05", -300);
    const credit = categorized("utility-reversal-12", "2026-06-12", 300);
    const reversed = active(
      monthOutlook(
        input({ rows: [...variable, debit, credit], recurring: [series(300, [debit.id])] }),
      ),
    );
    const neverPosted = active(monthOutlook(input({ rows: variable, recurring: [series(300)] })));
    expect(reversed).toMatchObject({ spent: 2100, dueRecurring: 300 });
    expect(reversed.dueCharges[0]).toMatchObject({ late: true });
    // 2,100 + 20 × (2/7 × 3,900 ÷ 30 + 5/7 × 210) + 300.
    expect(neverPosted.projection?.total).toBeCloseTo(6142.86, 2);
    expect(reversed.projection?.total).toBeCloseTo(neverPosted.projection!.total, 2);
  });

  it("takes a series out of the pace once when it posts both before and after the data day", () => {
    const before = categorized("utility-5", "2026-06-05", -100);
    const after = categorized("utility-14", "2026-06-14", -100);
    const both = active(
      monthOutlook(
        input({
          rows: [...variable, before, after],
          recurring: [series(100, [before.id, after.id])],
        }),
      ),
    );
    const beforeOnly = active(
      monthOutlook(input({ rows: [...variable, before], recurring: [series(100, [before.id])] })),
    );
    // Pace (2,200 − 100) ÷ 10 = 210: 2,200 + 20 × (2/7 × 4,100 ÷ 30 + 5/7 × 210).
    expect(beforeOnly.projection?.total).toBeCloseTo(5980.95, 2);
    expect(both.projection?.total).toBeCloseTo(beforeOnly.projection!.total, 2);
  });
});

describe("monthOutlook — no crossing on the data day itself", () => {
  it("starts the crossing search after the synced data day, which a later refund offset", () => {
    // 1,000 by the 4th (synced), a 500 refund on the 13th (after the data day): the
    // path runs on from the 500 that stands, at 2/7 × 140 + 5/7 × 100 a day, and
    // passes 800 on the 13th.
    const refund: OutlookRow = { ...spend("2026-06-13", 0), chargedAmount: 500 };
    const outlook = active(
      monthOutlook(input({ target: 800, rows: [spend("2026-06-04", 1000), refund] })),
    );
    expect(outlook).toMatchObject({ spent: 500, remaining: 300 });
    expect(outlook.projection?.projected[0]).toBe(1000);
    expect(outlook.projection?.projected[1]).toBeCloseTo(611.43, 2);
    expect(outlook.crossingDate).toBe("2026-06-13");
  });
});
