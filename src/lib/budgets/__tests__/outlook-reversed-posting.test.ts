import { describe, it, expect } from "vitest";
import {
  monthOutlook,
  type MonthOutlook,
  type MonthOutlookInput,
  type OutlookRecurringCharge,
  type OutlookRow,
} from "@/lib/budgets";

/** All figures and names invented. Rent is a confirmed monthly series of ₪4,000. */
const NOW = new Date("2026-06-20T09:00:00Z");

function input(over: Partial<MonthOutlookInput> = {}): MonthOutlookInput {
  return {
    month: { year: 2026, month: 6 },
    today: "2026-06-13",
    now: NOW,
    target: 20000,
    rows: [],
    recurring: [],
    history: [
      { month: { year: 2026, month: 3 }, expenses: 12000 },
      { month: { year: 2026, month: 4 }, expenses: 12000 },
      { month: { year: 2026, month: 5 }, expenses: 12000 },
    ],
    historyCompleteSince: "2025-06-01",
    lastSuccessfulSyncAt: new Date("2026-06-20T06:00:00Z"),
    freshestSuccessfulSyncAt: new Date("2026-06-20T06:00:00Z"),
    credentialCount: 1,
    sync: { running: false, banksDone: 0 },
    ...over,
  };
}

function row(
  id: string,
  date: string,
  chargedAmount: number,
  categoryId: string,
  over: Partial<OutlookRow> = {},
): OutlookRow {
  return {
    id,
    date,
    description: categoryId === "rent" ? "דירה לדוגמה" : "סופר לדוגמה",
    chargedAmount,
    categoryId,
    categoryType: "expense",
    reconciliationRole: null,
    ...over,
  };
}

const groceries = row("groceries-3", "2026-06-03", -600, "groceries");
const rentDebit = row("rent-10", "2026-06-10", -4000, "rent");
const rentReversal = row("rent-reversal-11", "2026-06-11", 4000, "rent");
const rentReal = row("rent-15", "2026-06-15", -4000, "rent");

/** The rent series as the store reports it: posted as a spend row, through these postings. */
function rent(expectedDate: string, postingIds?: string[]): OutlookRecurringCharge {
  return {
    id: "series-rent",
    amount: 4000,
    expectedDate,
    arrived: true,
    awaitingCategory: false,
    cadence: "monthly",
    ...(postingIds ? { postingIds } : {}),
  };
}

const active = (outlook: MonthOutlook) => {
  if (outlook.state !== "active") throw new Error(`expected active, got ${outlook.state}`);
  return outlook;
};

describe("monthOutlook — a reversed posting is not an arrival", () => {
  it("keeps a series whose only posting was reversed due and late, spent unchanged", () => {
    const outlook = active(
      monthOutlook(
        input({
          rows: [groceries, rentDebit, rentReversal],
          recurring: [rent("2026-06-10", [rentDebit.id])],
        }),
      ),
    );
    expect(outlook).toMatchObject({ spent: 600, dueRecurring: 4000, remaining: 15400 });
    expect(outlook.dueCharges).toEqual([
      {
        id: "series-rent",
        amount: 4000,
        expectedDate: "2026-06-10",
        arrived: false,
        awaitingCategory: false,
        cadence: "monthly",
        late: true,
      },
    ]);
  });

  it("leaves remaining lower by the charge than taking the store's arrival as given", () => {
    const rows = [groceries, rentDebit, rentReversal];
    const asGiven = active(monthOutlook(input({ rows, recurring: [rent("2026-06-10")] })));
    const judged = active(
      monthOutlook(input({ rows, recurring: [rent("2026-06-10", [rentDebit.id])] })),
    );
    expect(asGiven.remaining).toBe(19400);
    expect(judged.remaining).toBe(15400);
    expect(judged.spent).toBe(asGiven.spent);
  });

  it("arrives once the real posting lands, counted once", () => {
    const outlook = active(
      monthOutlook(
        input({
          today: "2026-06-16",
          rows: [groceries, rentDebit, rentReversal, rentReal],
          recurring: [rent("2026-06-15", [rentDebit.id, rentReal.id])],
        }),
      ),
    );
    expect(outlook).toMatchObject({
      spent: 4600,
      dueRecurring: 0,
      dueCharges: [],
      remaining: 15400,
    });
  });

  describe("is an ordinary arrival when the credit is not a reversal", () => {
    it.each([
      ["of a different amount", row("credit", "2026-06-11", 3999, "rent"), 1.0],
      ["in a different category", row("credit", "2026-06-11", 4000, "home"), 0],
      ["dated before the debit", row("credit", "2026-06-09", 4000, "rent"), 0],
      ["more than seven days after it", row("credit", "2026-06-18", 4000, "rent"), 0],
    ])("a credit %s", (_, credit, spentAfterCredit) => {
      const outlook = active(
        monthOutlook(
          input({
            today: "2026-06-19",
            rows: [groceries, rentDebit, credit],
            recurring: [rent("2026-06-10", [rentDebit.id])],
          }),
        ),
      );
      expect(outlook).toMatchObject({
        spent: 600 + spentAfterCredit,
        dueRecurring: 0,
        dueCharges: [],
      });
    });
  });

  it("with two equal postings and one credit, reverses one and the other still arrives", () => {
    const earlier = row("rent-8", "2026-06-08", -4000, "rent");
    const outlook = active(
      monthOutlook(
        input({
          rows: [groceries, earlier, rentDebit, rentReversal],
          recurring: [rent("2026-06-10", [earlier.id, rentDebit.id])],
        }),
      ),
    );
    expect(outlook).toMatchObject({ spent: 4600, dueRecurring: 0, dueCharges: [] });
  });

  it("projects past the history window on this month's variable pace, the reversed charge still to land", () => {
    const rows = [
      row("groceries-2", "2026-06-02", -800, "groceries"),
      row("groceries-12", "2026-06-12", -1200, "groceries"),
      rentDebit,
      rentReversal,
    ];
    const outlook = active(
      monthOutlook(
        input({ today: "2026-06-20", rows, recurring: [rent("2026-06-10", [rentDebit.id])] }),
      ),
    );
    // Variable pace 2000 ÷ 20 days = 100 a day over 10 days left, plus the rent landing.
    expect(outlook.projectionBasis).toBe("this-month-pace");
    expect(outlook.projection?.total).toBe(7000);
    expect(outlook.projection?.projected.slice(0, 3)).toEqual([2000, 6100, 6200]);
    expect(outlook.projection!.total).toBeGreaterThanOrEqual(outlook.spent + outlook.dueRecurring);
  });

  describe("a series arrived through a smaller posting beside a reversed one", () => {
    const rows = [
      row("groceries-2", "2026-06-02", -800, "groceries"),
      row("groceries-12", "2026-06-12", -1200, "groceries"),
      rentDebit,
      rentReversal,
      row("rent-fee-12", "2026-06-12", -50, "rent"),
    ];
    const recurring = [rent("2026-06-10", [rentDebit.id, "rent-fee-12"])];

    it("subtracts from the pace only what its unreversed postings put in spent", () => {
      const outlook = active(monthOutlook(input({ today: "2026-06-20", rows, recurring })));
      // Spent 2050, of which the series' unreversed posting is 50: pace 2000 ÷ 20 days.
      expect(outlook).toMatchObject({ spent: 2050, dueRecurring: 0 });
      expect(outlook.projectionBasis).toBe("this-month-pace");
      expect(outlook.projection?.projected.slice(0, 3)).toEqual([2050, 2150, 2250]);
      expect(outlook.projection?.total).toBe(3050);
    });

    it("keeps the pace basis mid-month instead of falling back to the usual month", () => {
      const outlook = active(monthOutlook(input({ today: "2026-06-13", rows, recurring })));
      expect(outlook.projectionBasis).toBe("this-month-pace");
      expect(outlook.projection!.total).toBeGreaterThan(outlook.spent + outlook.dueRecurring);
    });
  });

  it("treats a series with an ordinary, unreversed posting exactly as before", () => {
    const rows = [groceries, rentDebit];
    const before = monthOutlook(input({ rows, recurring: [rent("2026-06-10")] }));
    const judged = monthOutlook(input({ rows, recurring: [rent("2026-06-10", [rentDebit.id])] }));
    expect(judged).toEqual(before);
    expect(judged).toMatchObject({ spent: 4600, dueRecurring: 0, remaining: 15400 });
  });

  describe("judges reversals on the due rule's evidence (#412)", () => {
    const rentEarly = row("rent-2", "2026-06-02", -4000, "rent");
    const furniture = { description: "רהיטים לדוגמה" };
    const purchase = row("furniture-28", "2026-05-28", -4000, "rent", furniture);
    const refund = row("furniture-refund-4", "2026-06-04", 4000, "rent", furniture);
    const recurring = [rent("2026-06-02", [rentEarly.id])];
    const evidence = (rows: OutlookRow[]) =>
      rows.map(({ id, date, description, chargedAmount, categoryId, categoryType }) => ({
        id,
        date,
        description,
        chargedAmount,
        categoryId,
        categoryType,
      }));
    const syncedOn = (day: string) => ({
      today: "2026-06-07",
      lastSuccessfulSyncAt: new Date(`${day}T06:00:00Z`),
      freshestSuccessfulSyncAt: new Date(`${day}T06:00:00Z`),
    });

    it.each(["2026-06-07", "2026-06-05", "2026-06-02"])(
      "with the data day on %s, leaves the rent arrived when the refund takes back its own purchase from the month before, as a refund that pairs with nothing would",
      (day) => {
        const judged = monthOutlook(
          input({
            ...syncedOn(day),
            rows: [rentEarly, refund],
            reversalEvidence: evidence([purchase, rentEarly, refund]),
            recurring,
          }),
        );
        const unpaired = monthOutlook(
          input({
            ...syncedOn(day),
            rows: [rentEarly, { ...refund, categoryId: "furniture" }],
            recurring,
          }),
        );
        expect(judged).toEqual(unpaired);
        expect(active(judged).dueCharges).toEqual([]);
      },
    );

    it("pairs over the month's counted rows alone without it, so the refund reverses the rent", () => {
      const outlook = active(
        monthOutlook(input({ ...syncedOn("2026-06-07"), rows: [rentEarly, refund], recurring })),
      );
      expect(outlook.dueCharges.map((c) => c.id)).toEqual(["series-rent"]);
    });
  });
});
