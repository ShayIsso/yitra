/**
 * #353: the three home surfaces that say what recurring is still due this
 * month — the month outlook (the hero's קבועים), the recurring insight card
 * and the upcoming section's "עוד החודש" group — read one rule, so over the
 * same data they show the same charges, count and subtotal. Each world runs
 * through all three real entry points; only the DB reads are faked.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  WORLDS,
  debit,
  evidenceOf,
  monthRows,
  series,
  type RecurringWorld,
} from "@/lib/budgets/__tests__/recurring-world";

let world: RecurringWorld;

vi.mock("@/lib/analytics", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/analytics")>();
  return {
    ...original,
    getMonthTransactionDetails: vi.fn(async (year: number, month: number) =>
      monthRows(world, { year, month }),
    ),
    getTransactionDetailsBetween: vi.fn(async (from: string, to: string) =>
      world.rows.filter((r) => r.date >= from && r.date <= to),
    ),
    getRollupCategories: vi.fn(async () => []),
    getAccountBalances: vi.fn(async () => []),
  };
});

vi.mock("@/lib/recurring-detection", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/recurring-detection")>();
  return {
    ...original,
    drizzleRecurringStore: {
      getPersistedPatterns: vi.fn(async () => world.patterns),
      getTransactionsForDetection: vi.fn(async () => evidenceOf(world.rows)),
    },
  };
});

vi.mock("@/lib/budgets", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/budgets")>();
  return {
    ...original,
    getBudgetStatuses: vi.fn(async () => []),
    getMonthlyTargets: vi.fn(async () => ({ expenseTarget: null, savingsTarget: null })),
  };
});

vi.mock("@/lib/transactions", () => ({
  getUncategorizedTransactionCount: vi.fn(async () => 0),
}));

vi.mock("@/lib/ai-categorization", () => ({
  createReviewStore: () => ({ getPendingSuggestionCount: async () => 0 }),
}));

import { getMonthOutlookWithStore, type MonthOutlookStore } from "@/lib/budgets";
import type { Insight } from "@/lib/analytics/insights";
import { GET as getInsights } from "../insights/route";
import { GET as getUpcoming } from "../recurring-upcoming/route";

type Group = { charges: { id: string }[]; total: number };

/** The month outlook over the world, through its real store seam; a target so it reaches `active`. */
function outlookStore(w: RecurringWorld): MonthOutlookStore {
  return {
    async loadMonth(month) {
      return monthRows(w, month);
    },
    async accountHistoryStarts() {
      return [{ credentialId: "cred-bank", earliest: "2024-01-01" }];
    },
    async expenseTarget() {
      return 20000;
    },
    async recurring() {
      return { patterns: w.patterns, transactions: evidenceOf(w.rows) };
    },
    async credentialBankTypes() {
      return ["discount"];
    },
    async lastRunPerBank() {
      return [];
    },
    async lastRecordedSuccessPerBank() {
      return [{ bank: "discount", finishedAt: w.now }];
    },
    async firstRecordedSuccessAt() {
      return w.now;
    },
    async syncRunningSince() {
      return null;
    },
  };
}

async function surfaces(w: RecurringWorld) {
  world = w;
  vi.setSystemTime(w.now);
  const outlook = await getMonthOutlookWithStore(
    w.month,
    { today: w.today, now: w.now },
    outlookStore(w),
  );
  if (outlook.state !== "active") throw new Error(`expected active, got ${outlook.state}`);

  const upcoming = (await (await getUpcoming()).json()) as { thisMonth: Group; later: Group };

  const query = `?year=${w.month.year}&month=${w.month.month}`;
  const { insights } = (await (
    await getInsights(new Request(`http://localhost:3000/api/insights${query}`))
  ).json()) as { insights: Insight[] };
  const card = insights.find((i) => i.kind === "upcoming-recurring");

  const ids = (charges: { id: string }[]) => charges.map((c) => c.id).sort();
  return {
    outlook: {
      ids: ids(outlook.dueCharges),
      count: outlook.dueCharges.length,
      total: outlook.dueRecurring,
    },
    insight: card
      ? { ids: ids(card.charges), count: card.charges.length, total: card.total }
      : { ids: [], count: 0, total: 0 },
    thisMonth: {
      ids: ids(upcoming.thisMonth.charges),
      count: upcoming.thisMonth.charges.length,
      total: upcoming.thisMonth.total,
    },
    later: ids(upcoming.later.charges),
  };
}

describe("recurring still due this month, across the home surfaces", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each(Object.entries(WORLDS))(
    "%s: the hero's קבועים, the insight card and עוד החודש show the same charges and subtotal",
    async (_, w) => {
      const { outlook, insight, thisMonth } = await surfaces(w);
      expect(insight).toEqual(outlook);
      expect(thisMonth).toEqual(outlook);
    },
  );

  it("lists an arrived charge's next cycle only under בהמשך, in no this-month figure", async () => {
    const { outlook, insight, thisMonth, later } = await surfaces(WORLDS.nextCycle);
    const arrived = "series-Invented Stream";
    expect(later).toEqual([arrived]);
    for (const figure of [outlook, insight, thisMonth]) {
      expect(figure).toMatchObject({ ids: ["series-Invented Phone"], count: 1, total: 90 });
    }
  });

  it("judges the upcoming month and silence on the Israel day, not the UTC one", async () => {
    // Last charged Apr 17: 44 days of silence on May 31, 45 (dead) on June 1.
    world = {
      month: { year: 2026, month: 6 },
      today: "2026-06-01",
      now: new Date("2026-06-01T09:00:00Z"),
      patterns: [series("Invented Stream")],
      rows: [
        debit("Invented Stream", "2026-03-17", 40),
        debit("Invented Stream", "2026-04-17", 40),
      ],
    };
    // 23:00 on May 31 in Israel: May, and the series is late but live.
    vi.setSystemTime(new Date("2026-05-31T20:00:00Z"));
    const may = await (await getUpcoming()).json();
    expect(may.today).toBe("2026-05-31");
    expect(may.thisMonth.charges).toMatchObject([
      { id: "series-Invented Stream", date: "2026-05-17", late: true },
    ]);
    // 01:30 on June 1 in Israel, still May 31 in UTC: June, and the series is dead.
    vi.setSystemTime(new Date("2026-05-31T22:30:00Z"));
    const june = await (await getUpcoming()).json();
    expect(june).toEqual({
      today: "2026-06-01",
      thisMonth: { charges: [], total: 0 },
      later: { charges: [], total: 0 },
    });
  });
});
