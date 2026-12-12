import { describe, it, expect } from "vitest";
import {
  buildInsightFacts,
  selectInsights,
  type InsightSources,
  type InsightTransactionRow,
  type RollupCategory,
} from "../index";

const categories: RollupCategory[] = [
  { id: "food", name: "מזון", color: "#111111", icon: "Apple", parentId: null },
  { id: "super", name: "סופר", color: "#222222", icon: "Cart", parentId: "food" },
  { id: "cafe", name: "בתי קפה", color: "#333333", icon: "Coffee", parentId: "food" },
  { id: "car", name: "רכב", color: "#444444", icon: "Car", parentId: null },
  { id: "salary", name: "משכורת", color: "#555555", icon: "Wallet", parentId: null },
  { id: "moves", name: "העברות", color: "#666666", icon: "Swap", parentId: null },
];

const typeOf: Record<string, InsightTransactionRow["categoryType"]> = {
  food: "expense",
  super: "expense",
  cafe: "expense",
  car: "expense",
  salary: "income",
  moves: "transfer",
};

let nextId = 1;
function row(
  date: string,
  chargedAmount: number,
  categoryId: string | null,
  extra: Partial<InsightTransactionRow> = {},
): InsightTransactionRow {
  return {
    id: `t${nextId++}`,
    date,
    description: "חנות לדוגמה",
    customDescription: null,
    chargedAmount,
    categoryId,
    categoryType: categoryId ? typeOf[categoryId] : null,
    reconciliationRole: null,
    ...extra,
  };
}

/** The sources, their recurring evidence every row they hold unless `overrides` brings its own. */
function sourcesAsOf(overrides: Partial<InsightSources>): Omit<InsightSources, "syncDay"> {
  const base = {
    month: { year: 2026, month: 3 },
    today: "2026-03-15",
    rows: { month: [], previous: [], beforePrevious: [] },
    reversalMarginRows: [],
    categories,
    balances: [],
    attention: { uncategorized: 0, needsReview: 0 },
    budgets: [],
    liveRecurring: [],
    recurringDue: { charges: [], total: 0 },
    expenseTarget: null,
    ...overrides,
  };
  const { month, previous, beforePrevious } = base.rows;
  return {
    ...base,
    reversalEvidence: overrides.reversalEvidence ?? [
      ...beforePrevious,
      ...previous,
      ...month,
      ...base.reversalMarginRows,
    ],
  };
}

/** {@link sources}, the last sync on today unless `overrides` says otherwise. */
function sources(overrides: Partial<InsightSources> = {}): InsightSources {
  const base = sourcesAsOf(overrides);
  const syncDay = overrides.syncDay === undefined ? { israelDay: base.today } : overrides.syncDay;
  return { ...base, syncDay };
}

describe("buildInsightFacts", () => {
  it("reduces empty sources to empty facts", () => {
    expect(buildInsightFacts(sources())).toEqual({
      month: { year: 2026, month: 3 },
      today: "2026-03-15",
      cardDebits: [],
      attention: { uncategorized: 0, needsReview: 0 },
      budgets: [],
      upcomingRecurring: { charges: [], total: 0 },
      categoryChanges: [],
      biggestExpense: null,
      recap: null,
    });
  });

  it("takes card debits from card accounts' next-debit estimates only", () => {
    const facts = buildInsightFacts(
      sources({
        balances: [
          {
            id: "card1",
            accountNumber: "1",
            balance: -1250.5,
            bankType: "max",
            displayName: "כרטיס א",
            nextDebitDate: "2026-03-18",
          },
          {
            id: "card2",
            accountNumber: "2",
            balance: 0,
            bankType: "visaCal",
            displayName: "כרטיס ב",
            nextDebitDate: null,
          },
          {
            id: "bank1",
            accountNumber: "3",
            balance: -400,
            bankType: "discount",
            displayName: "עו״ש",
            nextDebitDate: null,
          },
        ],
      }),
    );
    expect(facts.cardDebits).toEqual([
      { accountId: "card1", displayName: "כרטיס א", amount: 1250.5, date: "2026-03-18" },
    ]);
  });

  it("never calls a card debit whose date has passed upcoming", () => {
    const facts = buildInsightFacts(
      sources({
        balances: [
          {
            id: "card1",
            accountNumber: "1",
            balance: -1500,
            bankType: "max",
            displayName: "כרטיס א",
            nextDebitDate: "2026-03-14",
            chargedDebit: { date: "2026-03-14", amount: 1500 },
          },
          {
            id: "card2",
            accountNumber: "2",
            balance: -90,
            bankType: "visaCal",
            displayName: "כרטיס ב",
            nextDebitDate: "2026-03-18",
          },
        ],
      }),
    );
    expect(facts.cardDebits).toEqual([
      { accountId: "card2", displayName: "כרטיס ב", amount: 90, date: "2026-03-18" },
    ]);
  });

  describe("category changes", () => {
    it("compares top-level categories month-to-date against the same days last month", () => {
      const facts = buildInsightFacts(
        sources({
          rows: {
            month: [
              row("2026-03-02", -300, "super"),
              row("2026-03-10", -100, "cafe"),
              row("2026-03-20", -200, "car"),
              row("2026-03-01", 9000, "salary"),
            ],
            previous: [
              row("2026-02-05", -150, "super"),
              row("2026-02-14", -400, "car"),
              row("2026-02-20", -500, "car"),
            ],
            beforePrevious: [],
          },
        }),
      );
      expect(facts.categoryChanges).toEqual([
        {
          categoryId: "food",
          name: "מזון",
          color: "#111111",
          icon: "Apple",
          amount: 400,
          previous: 150,
        },
        { categoryId: "car", name: "רכב", color: "#444444", icon: "Car", amount: 0, previous: 400 },
      ]);
    });

    it("compares whole months once the month is closed", () => {
      const facts = buildInsightFacts(
        sources({
          today: "2026-04-02",
          rows: {
            month: [row("2026-03-20", -200, "car")],
            previous: [row("2026-02-14", -400, "car"), row("2026-02-27", -500, "car")],
            beforePrevious: [],
          },
        }),
      );
      expect(facts.categoryChanges).toEqual([
        {
          categoryId: "car",
          name: "רכב",
          color: "#444444",
          icon: "Car",
          amount: 200,
          previous: 900,
        },
      ]);
    });

    it("sums floored leaves, so one leaf's refund never offsets a sibling", () => {
      const facts = buildInsightFacts(
        sources({
          rows: {
            month: [row("2026-03-02", -300, "super"), row("2026-03-03", 50, "cafe")],
            previous: [],
            beforePrevious: [],
          },
        }),
      );
      expect(facts.categoryChanges.map((c) => [c.categoryId, c.amount])).toEqual([["food", 300]]);
    });

    it("never lets a row reconciliation flagged as the settlement lump inflate category spend", () => {
      const facts = buildInsightFacts(
        sources({
          rows: {
            month: [
              row("2026-03-02", -3000, "car", {
                description: "חיוב לכרטיס ויזה",
                reconciliationRole: "settlement_lump",
              }),
              row("2026-03-03", -120, "car", { description: "מוסך לדוגמה" }),
            ],
            previous: [],
            beforePrevious: [],
          },
        }),
      );
      expect(facts.categoryChanges.map((c) => [c.categoryId, c.amount])).toEqual([["car", 120]]);
    });

    it("leaves out a flagged settlement lump already typed transfer", () => {
      const facts = buildInsightFacts(
        sources({
          rows: {
            month: [
              row("2026-03-02", -3000, "moves", { reconciliationRole: "settlement_lump" }),
              row("2026-03-03", -120, "car"),
            ],
            previous: [],
            beforePrevious: [],
          },
        }),
      );
      expect(facts.categoryChanges.map((c) => [c.categoryId, c.amount])).toEqual([["car", 120]]);
      expect(facts.biggestExpense?.amount).toBe(120);
    });

    it("counts ordinary expenses whose description merely looks like a settlement", () => {
      const facts = buildInsightFacts(
        sources({
          rows: {
            month: [
              row("2026-03-02", -45, "car", { description: "דמי ניהול חשבון 2026" }),
              row("2026-03-03", -180, "car", { description: "חיוב ישיר ביטוח לדוגמה" }),
            ],
            previous: [],
            beforePrevious: [],
          },
        }),
      );
      expect(facts.categoryChanges.map((c) => [c.categoryId, c.amount])).toEqual([["car", 225]]);
      expect(facts.biggestExpense?.amount).toBe(180);
    });
  });

  describe("category changes through the data day (#415)", () => {
    // The last sync on 4 December, today the 14th.
    const rows = {
      month: [
        row("2026-12-02", -400, "super"),
        row("2026-12-04", -60, "cafe"),
        // A fresher institution's row, after the data day.
        row("2026-12-08", -500, "car"),
      ],
      previous: [
        row("2026-11-02", -300, "super"),
        row("2026-11-04", -120, "cafe"),
        row("2026-11-07", -1230, "car"),
        row("2026-11-09", 9400, "salary"),
      ],
      beforePrevious: [],
    };
    const december = (syncDay: InsightSources["syncDay"]) =>
      buildInsightFacts(
        sources({ month: { year: 2026, month: 12 }, today: "2026-12-14", syncDay, rows }),
      );

    it("compares both months through the data day, naming the days compared", () => {
      const facts = december({ israelDay: "2026-12-04" });
      expect(facts.comparedThrough).toBe(4);
      expect(facts.categoryChanges.map((c) => [c.categoryId, c.amount, c.previous])).toEqual([
        ["food", 460, 420],
      ]);
    });

    it("still counts a row after the data day where nothing is compared", () => {
      expect(december({ israelDay: "2026-12-04" }).biggestExpense?.amount).toBe(500);
    });

    it("compares through today and names no days when the sync is today", () => {
      const facts = december({ israelDay: "2026-12-14" });
      expect(JSON.stringify(facts)).not.toContain("comparedThrough");
      expect(facts.categoryChanges.map((c) => [c.categoryId, c.amount, c.previous])).toEqual([
        ["car", 500, 1230],
        ["food", 460, 420],
      ]);
    });

    it("compares a month with no data day yet as before: through today", () => {
      const asBefore = JSON.stringify(december({ israelDay: "2026-12-14" }));
      expect(JSON.stringify(december({ israelDay: "2026-11-28" }))).toBe(asBefore);
      expect(JSON.stringify(december(null))).toBe(asBefore);
    });

    it("compares a closed month whole, whatever the sync", () => {
      const closed = {
        month: rows.previous,
        previous: [row("2026-10-05", -800, "car")],
        beforePrevious: [],
      };
      const november = (syncDay: InsightSources["syncDay"]) =>
        JSON.stringify(
          buildInsightFacts(
            sources({
              month: { year: 2026, month: 11 },
              today: "2026-12-14",
              syncDay,
              rows: closed,
              reversalMarginRows: rows.month,
            }),
          ),
        );
      expect(november({ israelDay: "2026-12-04" })).toBe(november({ israelDay: "2026-12-14" }));
    });
  });

  describe("biggest expense", () => {
    it("is the month's largest expense charge so far, shown by its custom description", () => {
      const big = row("2026-03-09", -800, "super", {
        description: "סופר לדוגמה סניף",
        customDescription: "קנייה גדולה",
      });
      const facts = buildInsightFacts(
        sources({
          rows: {
            month: [
              row("2026-03-02", -300, "cafe"),
              big,
              row("2026-03-01", 9000, "salary"),
              row("2026-03-04", -5000, "moves"),
              row("2026-03-05", -2000, null),
              row("2026-03-25", -4000, "car"),
              row("2026-03-06", -9000, "car", { reconciliationRole: "settlement_lump" }),
            ],
            previous: [],
            beforePrevious: [],
          },
        }),
      );
      expect(facts.biggestExpense).toEqual({
        transactionId: big.id,
        description: "קנייה גדולה",
        amount: 800,
        date: "2026-03-09",
        categoryId: "super",
        categoryName: "סופר",
      });
    });

    describe("never names a reversed posting", () => {
      const cardOf = (month: InsightTransactionRow[]) =>
        selectInsights(
          buildInsightFacts(sources({ rows: { month, previous: [], beforePrevious: [] } })),
        ).find((i) => i.kind === "biggest-expense");

      it("names the largest charge that was not reversed", () => {
        const kept = row("2026-03-09", -800, "super");
        expect(
          cardOf([row("2026-03-05", -4000, "car"), row("2026-03-06", 4000, "car"), kept]),
        ).toMatchObject({ kind: "biggest-expense", transactionId: kept.id, amount: 800 });
      });

      it("is absent when every charge was reversed", () => {
        expect(cardOf([row("2026-03-05", -4000, "car"), row("2026-03-06", 4000, "car")])).toBe(
          undefined,
        );
      });

      it("still names a charge whose equal credit is not a reversal", () => {
        const charge = row("2026-03-05", -4000, "car");
        expect(
          cardOf([charge, row("2026-03-06", 4000, "super"), row("2026-03-09", -800, "super")]),
        ).toMatchObject({ transactionId: charge.id, amount: 4000 });
      });
    });

    describe("pairs a refund with its own merchant's purchase (#412)", () => {
      // Rows default to one shop; the series is another merchant. Invented figures.
      const seriesCharge = (date: string) => row(date, -40, "car", { description: "מנוי לדוגמה" });
      const biggestOf = (
        today: string,
        month: InsightTransactionRow[],
        previous: InsightTransactionRow[] = [],
      ) =>
        buildInsightFacts(sources({ today, rows: { month, previous, beforePrevious: [] } }))
          .biggestExpense;

      it("names the series' charge when the refund beside it takes back the shop's purchase", () => {
        const charge = seriesCharge("2026-03-06");
        expect(
          biggestOf("2026-03-09", [
            row("2026-03-05", -40, "car"),
            charge,
            row("2026-03-08", 40, "car"),
          ]),
        ).toMatchObject({ transactionId: charge.id, amount: 40 });
      });

      it("names it when the refunded purchase is dated in the month before", () => {
        const charge = seriesCharge("2026-03-02");
        expect(
          biggestOf(
            "2026-03-06",
            [charge, row("2026-03-04", 40, "car")],
            [row("2026-02-27", -40, "car")],
          ),
        ).toMatchObject({ transactionId: charge.id, amount: 40 });
      });

      describe("over the recurring evidence before the month", () => {
        const biggestWithEvidence = (
          purchase: InsightTransactionRow,
          charge: InsightTransactionRow,
        ) =>
          buildInsightFacts(
            sources({
              today: "2026-03-06",
              rows: {
                month: [charge, row("2026-03-04", 40, "car")],
                previous: [],
                beforePrevious: [],
              },
              reversalEvidence: [purchase],
            }),
          ).biggestExpense;

        it("names the series' charge when only the evidence holds the refunded purchase", () => {
          const charge = seriesCharge("2026-03-02");
          expect(biggestWithEvidence(row("2026-02-27", -40, "car"), charge)).toMatchObject({
            transactionId: charge.id,
            amount: 40,
          });
        });

        it("leaves a flagged settlement lump in the evidence out, so the refund takes the series' charge", () => {
          const lump = row("2026-02-27", -40, "car", { reconciliationRole: "settlement_lump" });
          expect(biggestWithEvidence(lump, seriesCharge("2026-03-02"))).toBeNull();
        });
      });
    });

    describe("across the month boundary", () => {
      // March 2026 judged closed in April; invented figures.
      const closedMarch = (
        month: InsightTransactionRow[],
        reversalMarginRows: InsightTransactionRow[],
        today = "2026-04-05",
      ) =>
        buildInsightFacts(
          sources({
            today,
            rows: { month, previous: [], beforePrevious: [] },
            reversalMarginRows,
          }),
        );

      it("never names a charge reversed in the next month's first days, which the month still books", () => {
        const reversedLater = row("2026-03-28", -4000, "car");
        const kept = row("2026-03-10", -800, "super");
        const facts = closedMarch(
          [row("2026-03-01", 9000, "salary"), reversedLater, kept],
          [row("2026-04-02", 4000, "car")],
        );
        expect(facts.biggestExpense).toMatchObject({ transactionId: kept.id, amount: 800 });
        expect(facts.recap).toMatchObject({ expenses: 4800 });
      });

      it("still names it while that credit is dated after today", () => {
        const listedAhead = row("2026-03-28", -4000, "car");
        const facts = closedMarch([listedAhead], [row("2026-04-03", 4000, "car")], "2026-04-02");
        expect(facts.biggestExpense).toMatchObject({ transactionId: listedAhead.id });
      });

      it("never names a row from beyond the month", () => {
        const kept = row("2026-03-10", -800, "super");
        const facts = closedMarch([kept], [row("2026-04-03", -9000, "car")]);
        expect(facts.biggestExpense).toMatchObject({ transactionId: kept.id });
        expect(facts.recap).toMatchObject({ expenses: 800 });
      });

      it("ignores a settlement lump among the margin rows", () => {
        const charge = row("2026-03-28", -4000, "car");
        const facts = closedMarch(
          [charge],
          [row("2026-04-02", 4000, "car", { reconciliationRole: "settlement_lump" })],
        );
        expect(facts.biggestExpense).toMatchObject({ transactionId: charge.id });
      });
    });

    it("is absent when the month has no expense charge", () => {
      const facts = buildInsightFacts(
        sources({
          rows: { month: [row("2026-03-03", 40, "cafe")], previous: [], beforePrevious: [] },
        }),
      );
      expect(facts.biggestExpense).toBeNull();
    });
  });

  describe("month recap", () => {
    const bigShop = row("2026-02-03", -1200, "super", { description: "סופר לדוגמה" });
    const february = [
      row("2026-02-01", 10000, "salary"),
      bigShop,
      row("2026-02-12", -300, "super"),
      row("2026-02-12", -200, "cafe"),
      row("2026-02-20", -500, "car"),
      row("2026-02-12", -3000, "car", { reconciliationRole: "settlement_lump" }),
      row("2026-02-10", -4000, "moves"),
    ];
    const january = [row("2026-01-04", -1000, "super"), row("2026-01-09", -900, "car")];
    const liveRecurring: InsightSources["liveRecurring"] = [
      { amount: 40, cadence: "monthly" },
      { amount: 60, cadence: "monthly" },
      { amount: 500, cadence: "annual" },
    ];

    it("recaps last month while the month is current, keeping the lump out of category figures", () => {
      const { recap } = buildInsightFacts(
        sources({
          rows: {
            month: [row("2026-03-02", -50, "cafe")],
            previous: february,
            beforePrevious: january,
          },
          liveRecurring,
          expenseTarget: 2000,
        }),
      );
      expect(recap).toMatchObject({
        month: { year: 2026, month: 2 },
        topCategory: { categoryId: "food", name: "מזון", color: "#111111", amount: 1700 },
        biggestChange: { categoryId: "food", name: "מזון", amount: 1700, previous: 1000 },
        mostExpensiveDay: { date: "2026-02-03", amount: 1200, topDescription: "סופר לדוגמה" },
        recurring: { count: 2, monthlyTotal: 100 },
      });
      expect(recap?.topCategory?.share).toBeCloseTo(0.773, 3);
    });

    it("keeps the recap's month totals equal to the Dashboard's, lump category and all", () => {
      const { recap } = buildInsightFacts(
        sources({
          rows: { month: [], previous: february, beforePrevious: january },
          expenseTarget: 5000,
        }),
      );
      expect(recap).toMatchObject({
        income: 10000,
        expenses: 5200,
        netSavings: 4800,
        savingsRate: 48,
        verdict: { target: 5000, over: true, by: 200 },
      });
    });

    it("recaps the month itself once it is closed", () => {
      const { recap } = buildInsightFacts(
        sources({
          month: { year: 2026, month: 2 },
          today: "2026-04-02",
          rows: { month: february, previous: january, beforePrevious: [] },
          expenseTarget: 7500,
        }),
      );
      expect(recap).toMatchObject({
        month: { year: 2026, month: 2 },
        expenses: 5200,
        verdict: { target: 7500, over: false, by: 2300 },
      });
    });

    it("has no savings rate without income and no verdict without a target", () => {
      const { recap } = buildInsightFacts(
        sources({
          today: "2026-04-02",
          rows: { month: [row("2026-03-05", -100, "car")], previous: [], beforePrevious: [] },
        }),
      );
      expect(recap).toMatchObject({
        income: 0,
        savingsRate: null,
        biggestChange: null,
        verdict: null,
      });
    });

    it("is absent when the recapped month has no income or expense", () => {
      const facts = buildInsightFacts(
        sources({
          rows: {
            month: [row("2026-03-02", -50, "cafe")],
            previous: [row("2026-02-10", -4000, "moves")],
            beforePrevious: [],
          },
        }),
      );
      expect(facts.recap).toBeNull();
    });

    it("is absent, like every month figure, for a month that has not started", () => {
      const facts = buildInsightFacts(
        sources({
          month: { year: 2026, month: 4 },
          rows: { month: [], previous: february, beforePrevious: january },
        }),
      );
      expect(facts).toMatchObject({ categoryChanges: [], biggestExpense: null, recap: null });
    });
  });

  /** A recapped month's rows, with the month before it and the next month's first days. */
  type Told = {
    before?: InsightTransactionRow[];
    month: InsightTransactionRow[];
    after?: InsightTransactionRow[];
  };

  describe.each([
    {
      told: "viewed directly once closed",
      recapOf: (recapped: InsightSources["month"], told: Told, today: string) =>
        buildInsightFacts(
          sources({
            month: recapped,
            today,
            rows: { month: told.month, previous: told.before ?? [], beforePrevious: [] },
            reversalMarginRows: told.after ?? [],
          }),
        ).recap,
    },
    {
      told: "as last month's recap while the next month runs",
      recapOf: (recapped: InsightSources["month"], told: Told, today: string) =>
        buildInsightFacts(
          sources({
            month: { year: recapped.year, month: recapped.month + 1 },
            today,
            rows: {
              month: told.after ?? [],
              previous: told.month,
              beforePrevious: told.before ?? [],
            },
          }),
        ).recap,
    },
  ])("the recap's most expensive day, $told", ({ recapOf }) => {
    // March 2026 unless named, invented figures; `april` holds only its first days.
    const march2026 = { year: 2026, month: 3 };
    const day = (
      march: InsightTransactionRow[],
      april: InsightTransactionRow[] = [],
      february: InsightTransactionRow[] = [],
    ) =>
      recapOf(march2026, { before: february, month: march, after: april }, "2026-04-20")
        ?.mostExpensiveDay;

    it("leaves out a charge reversed a few days later", () => {
      expect(
        day([
          row("2026-03-06", -2400, "car"),
          row("2026-03-09", 2400, "car"),
          row("2026-03-20", -700, "super", { description: "סופר לדוגמה" }),
        ]),
      ).toEqual({ date: "2026-03-20", amount: 700, topDescription: "סופר לדוגמה" });
    });

    it("leaves out the credit that reversed it, so its day keeps its other expenses", () => {
      expect(
        day([
          row("2026-03-06", -2400, "car"),
          row("2026-03-09", 2400, "car"),
          row("2026-03-09", -900, "cafe", { description: "קפה לדוגמה" }),
          row("2026-03-20", -700, "super"),
        ]),
      ).toEqual({ date: "2026-03-09", amount: 900, topDescription: "קפה לדוגמה" });
    });

    it("names the day's largest charge that stands", () => {
      expect(
        day([
          row("2026-03-06", -2400, "car", { description: "חיוב לדוגמה" }),
          row("2026-03-06", -800, "super", { description: "קנייה לדוגמה" }),
          row("2026-03-09", 2400, "car"),
          row("2026-03-20", -700, "super"),
        ]),
      ).toEqual({ date: "2026-03-06", amount: 800, topDescription: "קנייה לדוגמה" });
    });

    it("leaves out a charge on the month's last day reversed in the next month's first days, which the month still books", () => {
      const recap = recapOf(
        march2026,
        {
          month: [row("2026-03-31", -2400, "car"), row("2026-03-20", -700, "super")],
          after: [row("2026-04-02", 2400, "car")],
        },
        "2026-04-20",
      );
      expect(recap?.mostExpensiveDay).toMatchObject({ date: "2026-03-20", amount: 700 });
      expect(recap?.expenses).toBe(3100);
    });

    it("still counts that charge while the credit is dated after today", () => {
      const recap = recapOf(
        march2026,
        {
          month: [row("2026-03-31", -2400, "car"), row("2026-03-20", -700, "super")],
          after: [row("2026-04-02", 2400, "car")],
        },
        "2026-04-01",
      );
      expect(recap?.mostExpensiveDay).toMatchObject({ date: "2026-03-31", amount: 2400 });
    });

    it("still counts it when the credit reversed a nearer charge in the next month", () => {
      expect(
        day(
          [row("2026-03-31", -2400, "car"), row("2026-03-20", -700, "super")],
          [row("2026-04-01", -2400, "car"), row("2026-04-02", 2400, "car")],
        ),
      ).toMatchObject({ date: "2026-03-31", amount: 2400 });
    });

    it("ignores a settlement lump among the next month's first days", () => {
      expect(
        day(
          [row("2026-03-31", -2400, "car"), row("2026-03-20", -700, "super")],
          [row("2026-04-02", 2400, "car", { reconciliationRole: "settlement_lump" })],
        ),
      ).toMatchObject({ date: "2026-03-31", amount: 2400 });
    });

    it("nets a credit of another amount on its own day, the charge standing", () => {
      expect(
        day([
          row("2026-03-06", -800, "car"),
          row("2026-03-09", 300, "car"),
          row("2026-03-09", -900, "cafe"),
          row("2026-03-20", -700, "super"),
        ]),
      ).toMatchObject({ date: "2026-03-06", amount: 800 });
    });

    it("nets an equal credit from beyond the window on its own day, the charge standing", () => {
      expect(
        day([
          row("2026-03-06", -800, "car"),
          row("2026-03-14", 800, "car"),
          row("2026-03-14", -900, "cafe"),
          row("2026-03-20", -700, "super"),
        ]),
      ).toMatchObject({ date: "2026-03-06", amount: 800 });
    });

    describe("with a charge in the month before reversed in the month's first days", () => {
      const march = () => [
        row("2026-03-02", 2400, "car"),
        row("2026-03-02", -900, "cafe", { description: "קפה לדוגמה" }),
        row("2026-03-20", -700, "super"),
      ];

      it("leaves the credit out of its day, the month's expenses still lowered by it", () => {
        const recap = recapOf(
          march2026,
          { before: [row("2026-02-27", -2400, "car")], month: march() },
          "2026-04-20",
        );
        expect(recap?.mostExpensiveDay).toEqual({
          date: "2026-03-02",
          amount: 900,
          topDescription: "קפה לדוגמה",
        });
        expect(recap?.expenses).toBe(-800);
      });

      it("never names that charge in the month before's own recap", () => {
        const recap = recapOf(
          { year: 2026, month: 2 },
          {
            month: [row("2026-02-27", -2400, "car"), row("2026-02-20", -700, "super")],
            after: march().slice(0, 2),
          },
          "2026-03-20",
        );
        expect(recap?.mostExpensiveDay).toMatchObject({ date: "2026-02-20", amount: 700 });
      });

      it("reaches back as far as the window, a charge seven days before the credit", () => {
        expect(
          day(
            [row("2026-03-01", 2400, "car"), row("2026-03-01", -900, "cafe")],
            [],
            [row("2026-02-22", -2400, "car")],
          ),
        ).toMatchObject({ date: "2026-03-01", amount: 900 });
      });

      it("nets a credit on its own day when no charge in the month before's last days matches it", () => {
        expect(day(march(), [], [row("2026-02-20", -2400, "car")])).toMatchObject({
          date: "2026-03-20",
          amount: 700,
        });
      });

      it("keeps another merchant's charge standing when the credit is its own merchant's refund (#412)", () => {
        expect(
          day(
            [
              row("2026-03-02", -2400, "car", { description: "מנוי לדוגמה" }),
              row("2026-03-04", 2400, "car"),
              row("2026-03-21", -700, "super"),
            ],
            [],
            [row("2026-02-27", -2400, "car")],
          ),
        ).toMatchObject({ date: "2026-03-02", amount: 2400 });
      });

      it("nets it on its own day when the month before's charge was reversed there already", () => {
        expect(
          day(march(), [], [row("2026-02-27", -2400, "car"), row("2026-02-28", 2400, "car")]),
        ).toMatchObject({ date: "2026-03-20", amount: 700 });
      });

      it("ignores a settlement lump among the month before's rows", () => {
        expect(
          day(
            march(),
            [],
            [row("2026-02-27", -2400, "car", { reconciliationRole: "settlement_lump" })],
          ),
        ).toMatchObject({ date: "2026-03-20", amount: 700 });
      });
    });
  });

  it("names each budget after its category", () => {
    const facts = buildInsightFacts(
      sources({
        budgets: [
          { budgetId: "b1", categoryId: "car", verdict: "at-risk", spent: 450, limit: 500 },
        ],
      }),
    );
    expect(facts.budgets).toEqual([
      {
        budgetId: "b1",
        categoryId: "car",
        categoryName: "רכב",
        verdict: "at-risk",
        spent: 450,
        limit: 500,
      },
    ]);
  });

  it("passes the recurring charges due this month through with the rule's subtotal, named for display", () => {
    const due = (id: string, displayName: string | null, amount: number) => ({
      id,
      merchant: `invented ${id}`,
      displayName,
      amount,
      date: "2026-03-20",
      late: false,
      awaitingCategory: false,
      cadence: "monthly" as const,
    });
    const facts = buildInsightFacts(
      sources({
        recurringDue: {
          charges: [due("r1", "מנוי לדוגמה", 33.33), due("r2", null, 20)],
          total: 53.33,
        },
      }),
    );
    expect(facts.upcomingRecurring).toEqual({
      charges: [
        {
          id: "r1",
          name: "מנוי לדוגמה",
          amount: 33.33,
          date: "2026-03-20",
          late: false,
          cadence: "monthly",
        },
        {
          id: "r2",
          name: "invented r2",
          amount: 20,
          date: "2026-03-20",
          late: false,
          cadence: "monthly",
        },
      ],
      total: 53.33,
    });
  });
});
