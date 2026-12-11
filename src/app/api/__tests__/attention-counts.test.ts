/**
 * #374: the attention section's late-recurring count is the number of `late`
 * charges in `/api/recurring-upcoming`'s this-month group, for the same data.
 * Only the DB reads are faked; the rule runs for real.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  debit,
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

vi.mock("@/lib/analytics", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/analytics")>();
  return {
    ...original,
    getMonthTransactionDetails: vi.fn(async (year: number, month: number) =>
      monthRows(world, { year, month }),
    ),
  };
});

vi.mock("@/lib/recurring-detection", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/recurring-detection")>();
  return {
    ...original,
    countPendingAnomalies: vi.fn(async () => 1),
    drizzleRecurringStore: {
      getPersistedPatterns: vi.fn(async () => world.patterns),
      getTransactionsForDetection: vi.fn(async () => evidenceOf(world.rows)),
    },
  };
});

vi.mock("@/lib/transactions", () => ({
  getUncategorizedTransactionCount: vi.fn(async () => 3),
}));

vi.mock("@/lib/ai-categorization", () => ({
  createReviewStore: () => ({ getPendingSuggestionCount: async () => 2 }),
}));

vi.mock("@/lib/reconciliation/inbox-store", () => ({
  getPendingGroupCount: vi.fn(async () => 4),
}));

import { countPendingAnomalies } from "@/lib/recurring-detection";
import { GET as getAttention } from "../attention-counts/route";
import { GET as getUpcoming } from "../recurring-upcoming/route";

function june(
  today: string,
  patterns: RecurringWorld["patterns"],
  rows: RecurringWorld["rows"],
): RecurringWorld {
  return {
    month: { year: 2026, month: 6 },
    today,
    now: new Date(`${today}T09:00:00Z`),
    patterns,
    rows,
  };
}

/** Rent and a phone bill were due on the 5th and 8th; a gym (the 20th) is still ahead. */
const twoLate = june(
  "2026-06-15",
  [series("Invented Rent"), series("Invented Phone"), series("Invented Gym")],
  [
    debit("Invented Rent", "2026-04-05", 3000),
    debit("Invented Rent", "2026-05-05", 3000),
    debit("Invented Phone", "2026-04-08", 150),
    debit("Invented Phone", "2026-05-08", 150),
    debit("Invented Gym", "2026-04-20", 120),
    debit("Invented Gym", "2026-05-20", 120),
  ],
);

/** This month's gym posting is there but uncategorized: awaiting a category, never late. */
const awaiting = june(
  "2026-06-15",
  [series("Invented Gym")],
  [
    debit("Invented Gym", "2026-04-02", 150),
    debit("Invented Gym", "2026-05-02", 150),
    debit("Invented Gym", "2026-06-02", 150, { categoryId: null, categoryType: null }),
  ],
);

const allArrived = june(
  "2026-06-15",
  [series("Invented Rent")],
  [
    debit("Invented Rent", "2026-04-05", 3000),
    debit("Invented Rent", "2026-05-05", 3000),
    debit("Invented Rent", "2026-06-05", 3000),
  ],
);

async function lateInUpcoming(): Promise<number> {
  const { thisMonth } = (await (await getUpcoming()).json()) as {
    thisMonth: { charges: { late: boolean }[] };
  };
  return thisMonth.charges.filter((c) => c.late).length;
}

describe("/api/attention-counts lateRecurring", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("counts every late charge, and equals the late charges the upcoming group lists", async () => {
    world = twoLate;
    vi.setSystemTime(world.now);
    const counts = await (await getAttention()).json();
    expect(counts.lateRecurring).toBe(2);
    expect(counts.lateRecurring).toBe(await lateInUpcoming());
  });

  it("does not count a posting that awaits its category", async () => {
    world = awaiting;
    vi.setSystemTime(world.now);
    expect((await (await getAttention()).json()).lateRecurring).toBe(0);
    expect(await lateInUpcoming()).toBe(0);
  });

  it("is zero when every charge arrived", async () => {
    world = allArrived;
    vi.setSystemTime(world.now);
    expect((await (await getAttention()).json()).lateRecurring).toBe(0);
  });

  it("judges the anomaly and late counts on one clock read, so a clock passing Israel midnight mid-read cannot split them (#376)", async () => {
    world = twoLate;
    vi.setSystemTime(world.now);
    const anomaliesJudgedAt: (Date | undefined)[] = [];
    vi.mocked(countPendingAnomalies).mockImplementationOnce(async (_store, now) => {
      anomaliesJudgedAt.push(now);
      // 00:30 on July 1 in Israel: a new day and a new month.
      vi.setSystemTime(new Date("2026-06-30T21:30:00Z"));
      return 1;
    });
    const counts = await (await getAttention()).json();
    expect(anomaliesJudgedAt).toEqual([world.now]);
    expect(counts.lateRecurring).toBe(2);
  });

  it("leaves the other counts as their sources report them, a series both late and an anomaly included", async () => {
    world = twoLate;
    vi.setSystemTime(world.now);
    expect(await (await getAttention()).json()).toEqual({
      uncategorized: 3,
      needsReview: 2,
      anomalies: 1,
      reviewQueue: 4,
      lateRecurring: 2,
    });
  });
});
