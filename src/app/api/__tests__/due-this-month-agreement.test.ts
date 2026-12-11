/**
 * #353: the three home surfaces that say what recurring is still due this
 * month — the month outlook (the hero's קבועים), the recurring insight card
 * and the upcoming section's "עוד החודש" group — read one rule, so over the
 * same data they show the same charges, count and subtotal. Each world runs
 * through all three real entry points; only the DB reads are faked. They and
 * home's attention count also agree on which charges are late (#400), which
 * hangs on the one read of the oldest successful sync.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  SYNC_DAY_WORLDS,
  WORLDS,
  debit,
  decemberNeverSynced,
  decemberOneBankBehind,
  decemberSynced,
  decemberSyncedAfterMidnight,
  decemberUnsynced,
  evidenceOf,
  monthRows,
  series,
  successfulSyncStoreOf,
  type RecurringWorld,
} from "@/lib/budgets/__tests__/recurring-world";

let world: RecurringWorld;

vi.mock("@/lib/budgets/outlook-drizzle-store", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/budgets/outlook-drizzle-store")>();
  return {
    ...original,
    drizzleSuccessfulSyncStore: {
      credentialBankTypes: () => successfulSyncStoreOf(world).credentialBankTypes(),
      lastRecordedSuccessPerBank: () => successfulSyncStoreOf(world).lastRecordedSuccessPerBank(),
      firstRecordedSuccessAt: () => successfulSyncStoreOf(world).firstRecordedSuccessAt(),
      syncRunningSince: () => successfulSyncStoreOf(world).syncRunningSince(),
    },
  };
});

vi.mock("@/lib/reconciliation/inbox-store", () => ({
  getPendingGroupCount: vi.fn(async () => 0),
}));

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
    countPendingAnomalies: vi.fn(async () => 0),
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
import { GET as getAttention } from "../attention-counts/route";
import { GET as getInsights } from "../insights/route";
import { GET as getUpcoming } from "../recurring-upcoming/route";

type Charge = { id: string; late: boolean };
type Group = { charges: Charge[]; total: number };

const ids = (charges: readonly { id: string }[]) => charges.map((c) => c.id).sort();

const figure = (charges: readonly Charge[], total: number) => ({
  ids: ids(charges),
  count: charges.length,
  total,
  late: ids(charges.filter((c) => c.late)),
});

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
    async lastRunPerBank() {
      return [];
    },
    ...successfulSyncStoreOf(w),
  };
}

/** The surfaces outside the hero: the insight card, the upcoming groups and the attention count. */
async function sections(w: RecurringWorld) {
  world = w;
  vi.setSystemTime(w.now);
  const upcoming = (await (await getUpcoming()).json()) as { thisMonth: Group; later: Group };

  const query = `?year=${w.month.year}&month=${w.month.month}`;
  const { insights } = (await (
    await getInsights(new Request(`http://localhost:3000/api/insights${query}`))
  ).json()) as { insights: Insight[] };
  const card = insights.find((i) => i.kind === "upcoming-recurring");

  const { lateRecurring } = (await (await getAttention()).json()) as { lateRecurring: number };
  return {
    insight: card ? figure(card.charges, card.total) : figure([], 0),
    thisMonth: figure(upcoming.thisMonth.charges, upcoming.thisMonth.total),
    later: ids(upcoming.later.charges),
    lateRecurring,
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
  return {
    outlook: figure(outlook.dueCharges, outlook.dueRecurring),
    ...(await sections(w)),
  };
}

describe("recurring still due this month, across the home surfaces", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each(Object.entries({ ...WORLDS, ...SYNC_DAY_WORLDS }))(
    "%s: the hero's קבועים, the insight card and עוד החודש show the same charges, subtotal and late ones",
    async (_, w) => {
      const { outlook, insight, thisMonth, lateRecurring } = await surfaces(w);
      expect(insight).toEqual(outlook);
      expect(thisMonth).toEqual(outlook);
      expect(lateRecurring).toBe(outlook.late.length);
    },
  );

  describe("late only once the data covers the due date (#400)", () => {
    const all = ["Gym", "Phone", "Rent", "Stream"].map((name) => `series-Invented ${name}`);

    it("on Dec 5 after a sync on Nov 28: all four still due at the same subtotal, none late", async () => {
      const synced = await surfaces(decemberSynced);
      const unsynced = await surfaces(decemberUnsynced);
      for (const figure of [unsynced.outlook, unsynced.insight, unsynced.thisMonth]) {
        expect(figure).toEqual({ ids: all, count: 4, total: 3310, late: [] });
      }
      expect(unsynced.lateRecurring).toBe(0);
      expect(synced.outlook).toEqual({ ids: all, count: 4, total: 3310, late: all });
      expect(synced.lateRecurring).toBe(4);
    });

    it("lets the oldest sync govern when one bank synced today and another in November", async () => {
      const { outlook, lateRecurring } = await surfaces(decemberOneBankBehind);
      expect(outlook).toMatchObject({ count: 4, late: [] });
      expect(lateRecurring).toBe(0);
    });

    it("counts a sync at 00:30 in Israel as that day: on Dec 8, Dec 5 is late, Dec 6 and 7 are not", async () => {
      const { outlook, lateRecurring } = await surfaces(decemberSyncedAfterMidnight);
      expect(outlook).toMatchObject({ count: 3, late: ["series-Invented Water"] });
      expect(lateRecurring).toBe(1);
    });

    it("marks nothing late with no successful sync", async () => {
      const { insight, thisMonth, lateRecurring } = await sections(decemberNeverSynced);
      expect(thisMonth).toEqual({ ids: all, count: 4, total: 3310, late: [] });
      expect(insight).toEqual(thisMonth);
      expect(lateRecurring).toBe(0);
    });
  });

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
      syncs: [{ bank: "discount", finishedAt: new Date("2026-05-31T19:00:00Z") }],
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
