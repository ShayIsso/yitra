import { describe, it, expect } from "vitest";
import {
  monthOutlook,
  type MonthOutlook,
  type MonthOutlookInput,
  type OutlookRecurringCharge,
  type OutlookRow,
} from "@/lib/budgets";
import { outlookInput } from "./recurring-world";

/**
 * A data day older than other rows already imported: banks sync one at a time,
 * so a fresher one has reported days the oldest hasn't (#373). All figures and
 * names invented. June 2026, usual month 4,200 → 140 a day of history.
 */
function input(over: Partial<MonthOutlookInput> = {}): MonthOutlookInput {
  return outlookInput({
    month: { year: 2026, month: 6 },
    today: "2026-06-15",
    now: new Date("2026-06-15T09:00:00Z"),
    target: 8000,
    rows: [],
    recurring: [],
    history: [
      { month: { year: 2026, month: 3 }, expenses: 4200 },
      { month: { year: 2026, month: 4 }, expenses: 4200 },
      { month: { year: 2026, month: 5 }, expenses: 4200 },
    ],
    historyCompleteSince: "2025-06-01",
    lastSuccessfulSyncAt: new Date("2026-06-05T06:00:00Z"),
    freshestSuccessfulSyncAt: new Date("2026-06-05T06:00:00Z"),
    credentialCount: 2,
    sync: { running: false, banksDone: 0 },
    ...over,
  });
}

let nextId = 0;
function expense(date: string, chargedAmount: number, categoryId = "shopping"): OutlookRow {
  nextId += 1;
  return {
    id: `row-${nextId}`,
    date,
    description: `חנות לדוגמה ${nextId}`,
    chargedAmount,
    categoryId,
    categoryType: "expense",
    reconciliationRole: null,
  };
}

const rent = (expectedDate: string, amount: number): OutlookRecurringCharge => ({
  id: "series-rent",
  name: "Invented Bill",
  amount,
  expectedDate,
  arrived: false,
  awaitingCategory: false,
  cadence: "monthly",
});

const active = (outlook: MonthOutlook) => {
  if (outlook.state !== "active") throw new Error(`expected active, got ${outlook.state}`);
  return outlook;
};

describe("monthOutlook — recurring still due on a stale data day (example 1)", () => {
  // Synced on the 15th and the 17th; today is the 17th. 1,500 on the 4th, and the
  // fresher bank's 6,000 flight on the 16th. Rent of 3,000 is due on the 25th.
  const example1 = (target: number) =>
    active(
      monthOutlook(
        input({
          today: "2026-06-17",
          now: new Date("2026-06-17T09:00:00Z"),
          target,
          lastSuccessfulSyncAt: new Date("2026-06-15T06:00:00Z"),
          rows: [expense("2026-06-04", -1500), expense("2026-06-16", -6000)],
          recurring: [rent("2026-06-25", 3000)],
        }),
      ),
    );

  it("ends the month at no less than spent plus the rent still due", () => {
    const outlook = example1(12000);
    expect(outlook).toMatchObject({ spent: 7500, dueRecurring: 3000, remaining: 1500 });
    expect(outlook.projection?.total).toBe(10500);
    expect(outlook.crossingDate).toBeNull();
  });

  it("lands the rent on its own day above the flight", () => {
    const projected = example1(12000).projection!.projected;
    // Index 0 is the 15th: the flight holds the path from the 16th, the rent lifts it on the 25th.
    expect(projected[1]).toBe(7500);
    expect(projected[10]).toBe(10500);
  });

  it("ends over the target whenever the hero is already over it", () => {
    const outlook = example1(10000);
    expect(outlook.overBy).toBe(500);
    expect(outlook.projection!.total).toBeGreaterThan(10000);
  });
});

describe("monthOutlook — a credit dated after the data day (example 2)", () => {
  // A 6,000 purchase on the 3rd, returned on the 12th. Synced on the 5th; today is the 15th.
  const purchase = expense("2026-06-03", -6000);
  const refund = expense("2026-06-12", 6000);
  // Pace 6,000 ÷ 7 at weight 5/14, history 140 at 9/14: 396.12 a day over the 25 days after the 5th.
  const rate = (9 / 14) * 140 + (5 / 14) * (6000 / 7);

  it("lowers the month end by the refund", () => {
    const outlook = active(monthOutlook(input({ rows: [purchase, refund] })));
    expect(outlook.spent).toBe(0);
    expect(outlook.projection?.actual[4]).toBe(6000);
    expect(outlook.projection?.total).toBeCloseTo(25 * rate, 1);
  });

  it("runs the projection from the spend that stands, the day after the data day", () => {
    const { projected } = active(monthOutlook(input({ rows: [purchase, refund] }))).projection!;
    expect(projected[0]).toBe(6000);
    expect(projected[1]).toBeCloseTo(rate, 1);
  });

  it("takes a refund in full when a later purchase follows it", () => {
    // The 100 on the 13th is a day the rate already covers.
    const later = expense("2026-06-13", -100);
    const outlook = active(monthOutlook(input({ rows: [purchase, refund, later] })));
    expect(outlook.projection?.total).toBeCloseTo(25 * rate, 1);
  });

  it("nets a refund against an earlier purchase after the data day before lowering the base", () => {
    // Which purchase a refund returns is unknowable: the 100 on the 8th is taken
    // as refunded first, so the base drops by 5,900 and the projection errs high.
    const earlier = expense("2026-06-08", -100);
    const outlook = active(monthOutlook(input({ rows: [purchase, earlier, refund] })));
    expect(outlook.projection?.total).toBeCloseTo(100 + 25 * rate, 1);
  });
});

describe("monthOutlook — a recurring posting reversed after the data day", () => {
  // 1,000 on the 2nd; a 300 utility posted on the 4th and reversed on the 9th,
  // with a 500 purchase on the 7th between them. Synced on the 5th.
  const variable = expense("2026-06-02", -1000);
  const purchase = expense("2026-06-07", -500);
  const debit = expense("2026-06-04", -300, "utilities");
  const reversal = expense("2026-06-09", 300, "utilities");
  const utility = (postingIds?: string[]): OutlookRecurringCharge => ({
    id: "series-utility",
    name: "Invented Bill",
    amount: 300,
    expectedDate: "2026-06-04",
    arrived: postingIds !== undefined,
    awaitingCategory: false,
    cadence: "monthly",
    ...(postingIds ? { postingIds } : {}),
  });

  it("projects as if the series never posted, the purchase between them notwithstanding", () => {
    const reversed = active(
      monthOutlook(
        input({
          rows: [variable, debit, purchase, reversal],
          recurring: [utility([debit.id])],
        }),
      ),
    );
    const neverPosted = active(
      monthOutlook(input({ rows: [variable, purchase], recurring: [utility()] })),
    );
    expect(reversed).toMatchObject({ spent: 1500, dueRecurring: 300 });
    expect(reversed.projection?.projected.slice(1)).toEqual(
      neverPosted.projection?.projected.slice(1),
    );
  });
});

describe("monthOutlook — a recurring charge corrected around a stale data day", () => {
  // 1,000 on the 2nd; rent of 3,000 posted on the 3rd, seen by the data day (the 5th).
  const variable = expense("2026-06-02", -1000);
  const posted = expense("2026-06-03", -3000, "rent");
  const series = (expectedDate: string, postingIds: string[]): OutlookRecurringCharge => ({
    id: "series-rent",
    name: "Invented Bill",
    amount: 3000,
    expectedDate,
    arrived: true,
    awaitingCategory: false,
    cadence: "monthly",
    postingIds,
  });
  // Pace (4,000 − 3,000) ÷ 7 at 5/14, history (4,200 − 3,000) ÷ 30 at 9/14: 76.73 a day.
  const postedOnce = () =>
    active(
      monthOutlook(
        input({ rows: [variable, posted], recurring: [series("2026-06-03", [posted.id])] }),
      ),
    );

  it("projects a charge reversed after the data day and posted again as if it posted once", () => {
    const reversal = expense("2026-06-07", 3000, "rent");
    const again = expense("2026-06-08", -3000, "rent");
    const corrected = active(
      monthOutlook(
        input({
          rows: [variable, posted, reversal, again],
          recurring: [series(again.date, [posted.id, again.id])],
        }),
      ),
    );
    expect(corrected).toMatchObject({ spent: 4000, dueRecurring: 0 });
    expect(postedOnce().projection?.total).toBeCloseTo(4000 + 25 * 76.73, 0);
    expect(corrected.projection?.total).toBeCloseTo(postedOnce().projection!.total, 2);
    expect(corrected.projection?.projected.slice(1)).toEqual(
      postedOnce().projection?.projected.slice(1),
    );
  });

  it("lets the reversal of one of two postings the data day saw lower the base", () => {
    // A duplicate 3,000 on the 4th, reversed on the 8th: the series still stands on
    // the 3rd's posting, so the reversal takes the duplicate out of the base (4,000).
    // The pace still counts it: (7,000 − 3,000) ÷ 7 at 5/14 + 40 at 9/14 = 229.80 a day.
    const duplicate = expense("2026-06-04", -3000, "rent");
    const reversal = expense("2026-06-08", 3000, "rent");
    const outlook = active(
      monthOutlook(
        input({
          rows: [variable, posted, duplicate, reversal],
          recurring: [series("2026-06-03", [posted.id, duplicate.id])],
        }),
      ),
    );
    expect(outlook).toMatchObject({ spent: 4000, dueRecurring: 0 });
    expect(outlook.projection?.total).toBeCloseTo(9744.9, 2);
  });
});

describe("monthOutlook — two postings of different amounts, both reversed after the data day", () => {
  // 1,000 on the 2nd; two postings of a 3,000 rent series seen by the data day
  // (the 5th), each reversed on the 7th and the 8th. Today is the 15th.
  const variable = expense("2026-06-02", -1000);
  const month = (first: number, second: number, postingOrder: "by-date" | "reversed") => {
    const a = expense("2026-06-03", -first, "rent");
    const b = expense("2026-06-04", -second, "rent");
    const postingIds = postingOrder === "by-date" ? [a.id, b.id] : [b.id, a.id];
    return active(
      monthOutlook(
        input({
          rows: [
            variable,
            a,
            b,
            expense("2026-06-07", first, "rent"),
            expense("2026-06-08", second, "rent"),
          ],
          recurring: [
            {
              id: "series-rent",
              name: "Invented Bill",
              amount: 3000,
              expectedDate: b.date,
              arrived: true,
              awaitingCategory: false,
              cadence: "monthly",
              postingIds,
            },
          ],
        }),
      ),
    );
  };
  // Pace (6,900 − 3,000) ÷ 7 at 5/14, history (4,200 − 3,000) ÷ 30 at 9/14.
  const rate = (5 / 14) * (3900 / 7) + (9 / 14) * 40;

  it("keeps the posting closest to the series amount as its stand-in, whichever posted first", () => {
    // The 3,000 stands in; the 2,900's reversal lowers the base to 4,000.
    for (const outlook of [month(3000, 2900, "by-date"), month(2900, 3000, "by-date")]) {
      expect(outlook).toMatchObject({ spent: 1000, dueRecurring: 3000 });
      expect(outlook.projection?.total).toBeCloseTo(4000 + 25 * rate, 2);
    }
  });

  it("keeps the earlier posting when both are as close, whatever order the postings are listed in", () => {
    // 3,100 on the 3rd stands in; the 2,900's reversal lowers the base to 4,100.
    const pace = (5 / 14) * (4000 / 7) + (9 / 14) * 40;
    for (const order of ["by-date", "reversed"] as const) {
      expect(month(3100, 2900, order).projection?.total).toBeCloseTo(4100 + 25 * pace, 2);
    }
  });
});

describe("monthOutlook — a purchase and its refund both after the data day (example 3)", () => {
  // 9,000 on the 8th refunded on the 12th; synced on the 5th, target 8,000.
  const rows = [expense("2026-06-08", -9000), expense("2026-06-12", 9000)];

  it("states no crossing beside a month end under the target", () => {
    const outlook = active(monthOutlook(input({ rows })));
    // History alone: 9/14 × 140 = 90 a day over the 25 days after the 5th.
    expect(outlook.projection?.total).toBeCloseTo(2250, 2);
    expect(outlook.crossingDate).toBeNull();
  });

  it("leaves the base alone: the refund only takes back a purchase the rate stood for", () => {
    const { projected } = active(monthOutlook(input({ rows }))).projection!;
    expect(projected.slice(0, 4)).toEqual([0, 90, 180, 270]);
  });
});

describe("monthOutlook — no data day, some institution synced this month (example 4)", () => {
  // The oldest institution last synced in May.
  const may = new Date("2026-05-30T06:00:00Z");

  it("says some institution synced this month when a fresher one did", () => {
    const outlook = active(
      monthOutlook(
        input({
          lastSuccessfulSyncAt: may,
          freshestSuccessfulSyncAt: new Date("2026-06-09T06:00:00Z"),
          rows: [expense("2026-06-09", -400)],
        }),
      ),
    );
    expect(outlook).toMatchObject({ dataDay: null, spent: 400, anySyncedThisMonth: true });
  });

  it("says none did when every institution last synced before the month, rows listed ahead or not", () => {
    // One credential synced on May 28; its bank had already listed an installment for June 2.
    const outlook = active(
      monthOutlook(
        input({
          today: "2026-06-04",
          now: new Date("2026-06-04T09:00:00Z"),
          credentialCount: 1,
          lastSuccessfulSyncAt: new Date("2026-05-28T06:00:00Z"),
          freshestSuccessfulSyncAt: new Date("2026-05-28T06:00:00Z"),
          rows: [expense("2026-06-02", -250)],
        }),
      ),
    );
    expect(outlook).toMatchObject({ dataDay: null, spent: 250, anySyncedThisMonth: false });
  });

  it("reads the month's first day in Israel, still the previous day in UTC", () => {
    const outlook = active(
      monthOutlook(
        input({
          lastSuccessfulSyncAt: may,
          freshestSuccessfulSyncAt: new Date("2026-05-31T22:30:00Z"),
        }),
      ),
    );
    expect(outlook.anySyncedThisMonth).toBe(true);
  });
});
