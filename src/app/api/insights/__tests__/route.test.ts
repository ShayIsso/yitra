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
    getOldestSuccessfulSyncDay: vi.fn(async () => null),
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
import {
  getBudgetStatuses,
  getOldestSuccessfulSyncDay,
  recurringDueThisMonth,
} from "@/lib/budgets";
import { projectUpcomingCharges } from "@/lib/recurring-detection";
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
    expect(Object.keys(body).sort()).toEqual(["insights", "today"]);
    expect(body.today).toBe("2026-06-15");
    expect(body.insights).toEqual([]);
  });

  it("compares the month through the sync day it reads once for every judgement", async () => {
    vi.setSystemTime(new Date("2026-12-14T09:00:00Z"));
    vi.mocked(getOldestSuccessfulSyncDay)
      .mockClear()
      .mockResolvedValueOnce({ israelDay: "2026-12-04" });
    await get("?year=2026&month=12");
    expect(getOldestSuccessfulSyncDay).toHaveBeenCalledTimes(1);
    expect(vi.mocked(buildInsightFacts).mock.calls[0][0].syncDay).toEqual({
      israelDay: "2026-12-04",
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
});
