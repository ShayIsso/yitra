import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/analytics", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/analytics")>();
  return {
    ...original,
    getMonthTransactionDetails: vi.fn(async () => []),
    getTransactionDetailsBetween: vi.fn(async () => []),
    getRollupCategories: vi.fn(async () => []),
    getAccountBalances: vi.fn(async () => []),
    buildInsightFacts: vi.fn(original.buildInsightFacts),
  };
});

vi.mock("@/lib/budgets", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/budgets")>();
  return {
    recurringDueThisMonth: vi.fn(original.recurringDueThisMonth),
    isMonthClosed: original.isMonthClosed,
    getSuccessfulSyncRange: vi.fn(
      async (): Promise<{ oldest: Date | null; freshest: Date | null }> => ({
        oldest: null,
        freshest: null,
      }),
    ),
    getBudgetStatuses: vi.fn(async () => []),
    getMonthlyTargets: vi.fn(async () => ({ expenseTarget: null, savingsTarget: null })),
  };
});

vi.mock("@/lib/recurring-detection", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/recurring-detection")>();
  return {
    ...original,
    projectUpcomingCharges: vi.fn(original.projectUpcomingCharges),
    drizzleRecurringStore: {
      getPersistedPatterns: vi.fn(async () => []),
      getTransactionsForDetection: vi.fn(async () => []),
    },
  };
});

vi.mock("@/lib/transactions", () => ({
  getUncategorizedTransactionCount: vi.fn(async () => 0),
}));

vi.mock("@/lib/ai-categorization", () => ({
  createReviewStore: () => ({ getPendingSuggestionCount: async () => 0 }),
}));

import {
  buildInsightFacts,
  getMonthTransactionDetails,
  getTransactionDetailsBetween,
  type MonthTransactionDetail,
} from "@/lib/analytics";
import { getBudgetStatuses, getSuccessfulSyncRange, recurringDueThisMonth } from "@/lib/budgets";
import {
  drizzleRecurringStore,
  projectUpcomingCharges,
  type DetectionTransaction,
} from "@/lib/recurring-detection";
import { getUncategorizedTransactionCount } from "@/lib/transactions";
import { GET } from "../route";

const get = (query: string) => GET(new Request(`http://localhost:3000/api/insights${query}`));

describe("GET /api/insights", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.mocked(buildInsightFacts).mockClear();
    vi.mocked(getMonthTransactionDetails).mockImplementation(async () => []);
    vi.mocked(getTransactionDetailsBetween)
      .mockReset()
      .mockImplementation(async () => []);
    vi.mocked(getBudgetStatuses).mockClear();
    vi.mocked(recurringDueThisMonth).mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("reads the month on the Israel calendar day while UTC is still on the previous one", async () => {
    // 22:30 UTC on May 31 is 01:30 on June 1 in Israel.
    vi.setSystemTime(new Date("2026-05-31T22:30:00Z"));
    const res = await get("?year=2026&month=6");
    expect(res.status).toBe(200);
    expect(vi.mocked(buildInsightFacts).mock.calls[0][0].today).toBe("2026-06-01");
    expect(getBudgetStatuses).toHaveBeenCalledWith(2026, 6, "2026-06-01");
    expect(vi.mocked(projectUpcomingCharges).mock.calls[0][2]).toEqual(
      new Date("2026-06-01T00:00:00.000Z"),
    );
    expect(vi.mocked(recurringDueThisMonth).mock.calls[0][0]).toMatchObject({
      month: { year: 2026, month: 6 },
      today: "2026-06-01",
    });
  });

  it("answers with the cards and the day they were judged on, keeping the reduced facts server-side", async () => {
    vi.setSystemTime(new Date("2026-06-15T09:00:00Z"));
    const res = await get("?year=2026&month=6");
    const body = await res.json();
    expect(Object.keys(body).sort()).toEqual(["insights", "today", "unsynced"]);
    expect(body.today).toBe("2026-06-15");
    expect(body.insights).toEqual([]);
  });

  it("compares the month through the sync day it reads once for every judgement", async () => {
    vi.setSystemTime(new Date("2026-12-14T09:00:00Z"));
    vi.mocked(getSuccessfulSyncRange)
      .mockClear()
      .mockResolvedValueOnce({
        oldest: new Date("2026-12-04T09:00:00Z"),
        freshest: new Date("2026-12-04T09:00:00Z"),
      });
    await get("?year=2026&month=12");
    expect(getSuccessfulSyncRange).toHaveBeenCalledTimes(1);
    expect(vi.mocked(buildInsightFacts).mock.calls[0][0].syncDay).toEqual({
      israelDay: "2026-12-04",
    });
  });

  describe("a month that holds a row a bank listed ahead", () => {
    // Invented: today is 6 December; the last sync was on 27 November and a
    // furniture installment dated 2 December is already listed.
    const row = (id: string, date: string): MonthTransactionDetail => ({
      id,
      date,
      description: "ריהוט לדוגמה",
      customDescription: null,
      chargedAmount: -260,
      categoryId: "furniture",
      categoryType: "expense",
      categoryName: null,
      categoryColor: null,
      categoryIcon: null,
      reconciliationRole: null,
    });
    const day = (iso: string) => new Date(`${iso}T09:00:00Z`);
    const syncedAt = (oldest: string, freshest: string) =>
      vi.mocked(getSuccessfulSyncRange).mockResolvedValue({
        oldest: day(oldest),
        freshest: day(freshest),
      });
    const kindsOf = async (query: string): Promise<string[]> =>
      ((await (await get(query)).json()) as { insights: { kind: string }[] }).insights.map(
        (i) => i.kind,
      );

    beforeEach(() => {
      vi.setSystemTime(new Date("2026-12-06T09:00:00Z"));
      vi.mocked(getMonthTransactionDetails).mockImplementation(async (year, month) =>
        month === 12
          ? [row("listed-ahead", "2026-12-02")]
          : year === 2026 && month === 11
            ? [row("november", "2026-11-02")]
            : [],
      );
      vi.mocked(getBudgetStatuses).mockResolvedValue([
        {
          budget: { id: "b1", categoryId: "furniture" },
          pace: { verdict: "over", spent: 260, limit: 200 },
        },
      ] as unknown as Awaited<ReturnType<typeof getBudgetStatuses>>);
      vi.mocked(getUncategorizedTransactionCount).mockResolvedValue(2);
    });

    afterEach(() => {
      vi.mocked(getSuccessfulSyncRange).mockResolvedValue({ oldest: null, freshest: null });
      vi.mocked(getBudgetStatuses).mockResolvedValue([]);
      vi.mocked(getUncategorizedTransactionCount).mockResolvedValue(0);
    });

    const SPENDING = ["biggest-expense", "budget-risk", "category-jump"];

    it("is silent about its spending when nothing of it has synced, and says so", async () => {
      syncedAt("2026-11-27", "2026-11-28");
      const body = await (await get("?year=2026&month=12")).json();
      expect(body.unsynced).toBe(true);
      expect(body.insights.map((i: { kind: string }) => i.kind)).toEqual([
        "uncategorized",
        "recap",
      ]);
    });

    it("keeps its insights when only some institutions have synced it", async () => {
      syncedAt("2026-11-27", "2026-12-04");
      expect(await kindsOf("?year=2026&month=12")).toEqual(
        expect.arrayContaining(["biggest-expense", "budget-risk"]),
      );
    });

    it("keeps its insights when every institution has synced it", async () => {
      syncedAt("2026-12-05", "2026-12-05");
      const body = await (await get("?year=2026&month=12")).json();
      expect(body.unsynced).toBe(false);
      expect(body.insights.map((i: { kind: string }) => i.kind)).toEqual(
        expect.arrayContaining(["biggest-expense", "budget-risk"]),
      );
    });

    it("leaves the other kinds exactly as a synced month has them", async () => {
      syncedAt("2026-12-05", "2026-12-05");
      const synced = await kindsOf("?year=2026&month=12");
      syncedAt("2026-11-27", "2026-11-28");
      const unsynced = await kindsOf("?year=2026&month=12");
      expect(unsynced).toEqual(synced.filter((kind) => !SPENDING.includes(kind)));
    });

    it("never calls a closed month unsynced, whatever its institutions last synced", async () => {
      syncedAt("2026-10-27", "2026-10-28");
      const body = await (await get("?year=2026&month=11")).json();
      expect(body.unsynced).toBe(false);
      expect(body.insights.map((i: { kind: string }) => i.kind)).toContain("biggest-expense");
    });

    it("never calls a first-run install unsynced", async () => {
      vi.mocked(getSuccessfulSyncRange).mockResolvedValue({ oldest: null, freshest: null });
      const body = await (await get("?year=2026&month=12")).json();
      expect(body.unsynced).toBe(false);
    });
  });

  it("rejects an invalid month with a 400", async () => {
    vi.setSystemTime(new Date("2026-06-15T09:00:00Z"));
    const res = await get("?year=2026&month=13");
    expect(res.status).toBe(400);
  });

  describe("a charge reversed across the month boundary", () => {
    // Invented figures: June 2026 judged closed on July 5.
    const detail = (
      id: string,
      date: string,
      chargedAmount: number,
      categoryId: string,
    ): MonthTransactionDetail => ({
      id,
      date,
      description: "חנות לדוגמה",
      customDescription: null,
      chargedAmount,
      categoryId,
      categoryType: "expense",
      categoryName: null,
      categoryColor: null,
      categoryIcon: null,
      reconciliationRole: null,
    });

    beforeEach(() => {
      vi.setSystemTime(new Date("2026-07-05T09:00:00Z"));
      vi.mocked(getMonthTransactionDetails).mockImplementation(async (year, month) =>
        year === 2026 && month === 6
          ? [
              detail("reversed", "2026-06-28", -4000, "car"),
              detail("kept", "2026-06-10", -800, "food"),
            ]
          : [],
      );
      vi.mocked(getTransactionDetailsBetween).mockImplementation(async (from) =>
        from === "2026-07-01" ? [detail("credit", "2026-07-02", 4000, "car")] : [],
      );
    });

    it("reads the days after the month apart from its rows", async () => {
      await get("?year=2026&month=6");
      expect(vi.mocked(getTransactionDetailsBetween).mock.calls).toEqual([
        ["2026-07-01", "2026-07-07"],
      ]);
    });

    it("names the month's biggest expense that stands, its expenses still booking the reversed one", async () => {
      const { insights } = await (await get("?year=2026&month=6")).json();
      expect(insights).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ kind: "biggest-expense", transactionId: "kept", amount: 800 }),
          expect.objectContaining({ kind: "recap", expenses: 4800 }),
        ]),
      );
    });

    describe("the recap's most expensive day", () => {
      // Invented figures: a charge on June's last day, reversed on July 2.
      const june = [
        detail("reversed-last-day", "2026-06-30", -2400, "car"),
        detail("standing", "2026-06-20", -700, "food"),
      ];
      const credit = detail("credit-july", "2026-07-02", 2400, "car");
      const expectJuneRecap = async (res: Response) => {
        const { insights } = await res.json();
        expect(insights).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              kind: "recap",
              month: { year: 2026, month: 6 },
              mostExpensiveDay: expect.objectContaining({ date: "2026-06-20", amount: 700 }),
              expenses: 3100,
            }),
          ]),
        );
      };

      it("judges the month viewed once closed with the days after it, read apart", async () => {
        vi.mocked(getMonthTransactionDetails).mockImplementation(async (_, month) =>
          month === 6 ? june : [],
        );
        vi.mocked(getTransactionDetailsBetween).mockImplementation(async (from) =>
          from === "2026-07-01" ? [credit] : [],
        );
        await expectJuneRecap(await get("?year=2026&month=6"));
      });

      it("judges last month's recap with this month's own first days, no further read", async () => {
        vi.mocked(getMonthTransactionDetails).mockImplementation(async (_, month) =>
          month === 6 ? june : month === 7 ? [credit] : [],
        );
        await expectJuneRecap(await get("?year=2026&month=7"));
        expect(vi.mocked(getTransactionDetailsBetween).mock.calls).toEqual([
          ["2026-08-01", "2026-08-07"],
        ]);
      });

      describe("when June's first days reversed a charge from May", () => {
        // Invented figures: May 30's charge reversed on June 2.
        const may = [detail("reversed-in-june", "2026-05-30", -2400, "car")];
        const juneWithCredit = [
          detail("credit-june", "2026-06-02", 2400, "car"),
          detail("spent-june-2", "2026-06-02", -900, "food"),
          detail("spent-june-20", "2026-06-20", -700, "food"),
        ];
        const expectJuneDay = async (res: Response) => {
          const { insights } = await res.json();
          expect(insights).toEqual(
            expect.arrayContaining([
              expect.objectContaining({
                kind: "recap",
                month: { year: 2026, month: 6 },
                mostExpensiveDay: expect.objectContaining({ date: "2026-06-02", amount: 900 }),
                expenses: -800,
              }),
            ]),
          );
        };

        beforeEach(() => {
          vi.mocked(getMonthTransactionDetails).mockImplementation(async (_, month) =>
            month === 5 ? may : month === 6 ? juneWithCredit : [],
          );
        });

        it("marks it from the month before already read for the closed month viewed", async () => {
          await expectJuneDay(await get("?year=2026&month=6"));
          expect(vi.mocked(getTransactionDetailsBetween).mock.calls).toEqual([
            ["2026-07-01", "2026-07-07"],
          ]);
        });

        it("marks it from the month before already read for last month's recap", async () => {
          await expectJuneDay(await get("?year=2026&month=7"));
          expect(vi.mocked(getTransactionDetailsBetween).mock.calls).toEqual([
            ["2026-08-01", "2026-08-07"],
          ]);
        });
      });
    });
  });

  describe("a flagged settlement lump two months back in the recurring evidence", () => {
    // Invented figures: April judged closed on May 5. Each credit takes back the
    // ₪40 debit of its own merchant when one is still unpaired, else the
    // nearest, so which debit the first credit takes decides the last one's.
    // Without the lump, March 1's credit takes February 27's debit, and the
    // chain ends with April 4's credit taking back April 2's.
    const car = (
      id: string,
      date: string,
      description: string,
      chargedAmount: number,
    ): MonthTransactionDetail => ({
      id,
      date,
      description,
      customDescription: null,
      chargedAmount,
      categoryId: "car",
      categoryType: "expense",
      categoryName: null,
      categoryColor: null,
      categoryIcon: null,
      reconciliationRole: null,
    });
    const february = [
      { ...car("lump", "2026-02-25", "Alphagarage", -40), reconciliationRole: "settlement_lump" },
      car("d1", "2026-02-27", "Betaparking", -40),
    ] satisfies MonthTransactionDetail[];
    const march = [
      car("c1", "2026-03-01", "Alphagarage", 40),
      car("d2", "2026-03-02", "Gammawash", -40),
      car("c2", "2026-03-06", "Betaparking", 40),
      car("d3", "2026-03-07", "Deltatyres", -40),
      car("c3", "2026-03-09", "Gammawash", 40),
      car("d4", "2026-03-14", "Epsilonfuel", -40),
      car("c4", "2026-03-14", "Deltatyres", 40),
      car("d5", "2026-03-18", "Zetacover", -40),
      car("c5", "2026-03-21", "Epsilonfuel", 40),
      car("d6", "2026-03-24", "Etalicence", -40),
      car("c6", "2026-03-25", "Zetacover", 40),
      car("d7", "2026-03-28", "Thetatow", -40),
      car("c7", "2026-03-31", "Etalicence", 40),
    ];
    const april = [
      car("reversed-in-april", "2026-04-02", "Iotaoil", -40),
      car("c8", "2026-04-04", "Thetatow", 40),
      { ...car("kept", "2026-04-06", "Kappashop", -30), categoryId: "food" },
    ];
    const asEvidence = (rows: MonthTransactionDetail[]): DetectionTransaction[] =>
      rows.map((r) => ({
        id: r.id,
        date: r.date,
        description: r.description,
        chargedAmount: r.chargedAmount,
        categoryId: r.categoryId,
        categoryType: r.categoryType,
        reconciliationRole: r.reconciliationRole ?? undefined,
      }));

    beforeEach(() => {
      vi.setSystemTime(new Date("2026-05-05T09:00:00Z"));
      vi.mocked(getMonthTransactionDetails).mockImplementation(async (_, month) =>
        month === 2 ? february : month === 3 ? march : month === 4 ? april : [],
      );
      vi.mocked(drizzleRecurringStore.getTransactionsForDetection).mockResolvedValue(
        asEvidence([...february, ...march, ...april]),
      );
    });

    afterEach(() => {
      vi.mocked(drizzleRecurringStore.getTransactionsForDetection).mockResolvedValue([]);
    });

    it("leaves it out of the pairing, as the months the route reads do", async () => {
      const { insights } = await (await get("?year=2026&month=4")).json();
      expect(insights).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ kind: "biggest-expense", transactionId: "kept", amount: 30 }),
        ]),
      );
    });
  });
});
