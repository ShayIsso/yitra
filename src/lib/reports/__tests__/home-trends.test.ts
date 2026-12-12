import { describe, it, expect } from "vitest";
import {
  buildHomeTrends,
  homeTrendRange,
  homeTrendWindowEnd,
  type HomeTrendsInput,
  type HomeTrendRow,
} from "../home-trends";
import type { AccountHistoryStart, RollupCategory } from "@/lib/analytics";
import type { SyncDay } from "@/lib/calendar";

// Invented taxonomy: one expense group with two leaves, an expense root leaf,
// an income leaf and an investment leaf.
const categories: RollupCategory[] = [
  { id: "food", name: "אוכל", color: "#f59e0b", icon: "Utensils", parentId: null },
  { id: "grocery", name: "סופר", color: "#fbbf24", icon: "ShoppingCart", parentId: "food" },
  { id: "dining", name: "מסעדות", color: "#f97316", icon: "Coffee", parentId: "food" },
  { id: "transport", name: "תחבורה", color: "#14b8a6", icon: "Bus", parentId: null },
  { id: "salary", name: "משכורת", color: "#10b981", icon: "Wallet", parentId: null },
  { id: "fund", name: "קרן", color: "#3b82f6", icon: "TrendingUp", parentId: null },
];

const TYPE_OF: Record<string, HomeTrendRow["categoryType"]> = {
  grocery: "expense",
  dining: "expense",
  transport: "expense",
  salary: "income",
  fund: "investment",
};

/** A row on `date`; `amount` is the signed charged amount (spend is negative). */
function row(date: string, categoryId: string, amount: number): HomeTrendRow {
  const c = categories.find((x) => x.id === categoryId)!;
  return {
    date,
    chargedAmount: amount,
    categoryType: TYPE_OF[categoryId],
    categoryId,
    categoryName: c.name,
    categoryColor: c.color,
    categoryIcon: c.icon,
    reconciliationRole: null,
  };
}

type Month = { year: number; month: number };

/** One credential whose history starts long before any fixture row. */
const ALL_HISTORY: AccountHistoryStart[] = [{ credentialId: "bank", earliest: "2000-01-01" }];

/**
 * The input for `selected` as of `today`: the rows the route would read for
 * it. The last sync is today unless `syncDay` says otherwise.
 */
function input(
  selected: Month,
  today: string,
  rows: HomeTrendRow[],
  historyStarts: AccountHistoryStart[] = ALL_HISTORY,
  syncDay: SyncDay | null = { israelDay: today },
): HomeTrendsInput {
  const { from, to } = homeTrendRange(selected, today);
  return {
    month: selected,
    today,
    syncDay,
    rows: rows.filter((r) => r.date >= from && r.date <= to),
    categories,
    historyStarts,
  };
}

const MARCH = { year: 2026, month: 3 };
const FEBRUARY = { year: 2026, month: 2 };

describe("homeTrendWindowEnd", () => {
  it("ends at the current month while the selected month is inside the last twelve", () => {
    expect(homeTrendWindowEnd({ year: 2025, month: 4 }, MARCH)).toEqual(MARCH);
    expect(homeTrendWindowEnd(MARCH, MARCH)).toEqual(MARCH);
  });

  it("ends at the selected month once it is older than that", () => {
    expect(homeTrendWindowEnd({ year: 2025, month: 3 }, MARCH)).toEqual({ year: 2025, month: 3 });
  });
});

describe("homeTrendRange", () => {
  it("reads the twelve months of the window", () => {
    expect(homeTrendRange(FEBRUARY, "2026-03-15")).toEqual({
      from: "2025-04-01",
      to: "2026-03-31",
    });
  });

  it("reaches back one more month when the selected month opens the window", () => {
    expect(homeTrendRange({ year: 2025, month: 4 }, "2026-03-15")).toEqual({
      from: "2025-03-01",
      to: "2026-03-31",
    });
  });
});

describe("buildHomeTrends — month totals", () => {
  it("reports the selected month's net totals, a refund lowering expenses", () => {
    const trends = buildHomeTrends(
      input(FEBRUARY, "2026-03-15", [
        row("2026-02-01", "salary", 10000),
        row("2026-02-03", "grocery", -3000),
        row("2026-02-09", "grocery", 400),
        row("2026-02-10", "fund", -1000),
      ]),
    );
    expect(trends.totals).toEqual({
      income: 10000,
      expenses: 2600,
      netSavings: 7400,
      investment: 1000,
      savingsRate: 74,
    });
  });

  it("has no savings rate in a month with no income, never a 0%", () => {
    const trends = buildHomeTrends(
      input(FEBRUARY, "2026-03-15", [row("2026-02-03", "grocery", -3000)]),
    );
    expect(trends.totals.savingsRate).toBeNull();
    expect(trends.totals.netSavings).toBe(-3000);
  });

  it("carries twelve months oldest first, with the selected month marked", () => {
    const trends = buildHomeTrends(
      input(FEBRUARY, "2026-03-15", [
        row("2026-02-01", "salary", 8000),
        row("2026-02-03", "grocery", -2000),
      ]),
    );
    expect(trends.months).toHaveLength(12);
    expect(trends.months[0]).toMatchObject({ year: 2025, month: 4, hasData: false });
    expect(trends.months[11]).toMatchObject({ year: 2026, month: 3 });
    expect(trends.selectedIndex).toBe(10);
    expect(trends.months[10]).toMatchObject({ income: 8000, expenses: 2000, savingsRate: 75 });
    expect(trends.months[11].savingsRate).toBeNull();
  });
});

describe("buildHomeTrends — rows dated ahead of today", () => {
  const rows = [
    row("2026-03-01", "salary", 10000),
    row("2026-03-04", "transport", -400),
    // An installment the bank already lists for later this month.
    row("2026-03-25", "transport", -900),
  ];

  it("leaves them out of a running month's figures: not spent yet", () => {
    const trends = buildHomeTrends(input(MARCH, "2026-03-15", rows));
    expect(trends.totals.expenses).toBe(400);
    expect(trends.months[trends.selectedIndex].expenses).toBe(400);
    const transport = trends.categories.rows[0];
    expect(transport.amount).toBe(400);
    expect(transport.series[trends.selectedIndex]).toBe(400);
  });

  it("counts them once the month has closed", () => {
    const trends = buildHomeTrends(input(MARCH, "2026-04-02", rows));
    expect(trends.totals.expenses).toBe(1300);
    expect(trends.categories.rows[0].amount).toBe(1300);
  });

  it("draws the running month's point the same whichever month is selected", () => {
    const withFebruary = [...rows, row("2026-02-10", "transport", -300)];
    const marchSelected = buildHomeTrends(input(MARCH, "2026-03-15", withFebruary));
    const februarySelected = buildHomeTrends(input(FEBRUARY, "2026-03-15", withFebruary));
    const marchPoint = (t: typeof marchSelected) => t.months.at(-1);
    expect(marchPoint(februarySelected)).toEqual(marchPoint(marchSelected));
    expect(marchPoint(februarySelected)?.expenses).toBe(400);
    const transport = (t: typeof marchSelected) =>
      t.categories.rows.find((r) => r.categoryId === "transport")?.series.at(-1);
    expect(transport(februarySelected)).toBe(400);
  });

  it("has no data in a running month whose only rows are dated ahead: a gap, not ₪0", () => {
    const onlyAhead = [row("2026-02-10", "transport", -300), row("2026-03-25", "transport", -900)];
    const trends = buildHomeTrends(input(FEBRUARY, "2026-03-15", onlyAhead));
    expect(trends.months.at(-1)?.hasData).toBe(false);
    expect(trends.categories.rows[0].series.at(-1)).toBeNull();
  });
});

describe("buildHomeTrends — partly synced history", () => {
  // The first sync reached the card only from Feb 10: February is only partly present.
  const rows = [
    row("2026-02-12", "grocery", -300),
    row("2026-03-03", "grocery", -900),
    row("2026-03-05", "transport", -200),
  ];
  const bank = { credentialId: "bank", earliest: "2025-06-01" };

  it("does not compare with a month a credential's history covers only part of", () => {
    const partial = { credentialId: "card", earliest: "2026-02-10" };
    const trends = buildHomeTrends(input(MARCH, "2026-03-20", rows, [bank, partial]));
    expect(trends.comparison).toEqual({ state: "incomplete-history" });
    expect(trends.categories.rows.every((r) => r.change === null)).toBe(true);
    expect(trends.quiet).toEqual([]);
  });

  it("compares once every credential's history covers the month before from its first day", () => {
    const covered = { credentialId: "card", earliest: "2026-02-01" };
    const trends = buildHomeTrends(input(MARCH, "2026-03-20", rows, [bank, covered]));
    expect(trends.comparison.state).toBe("shown");
  });

  it("is not held back by a rarely used card whose first row comes after both months", () => {
    const dormant = { credentialId: "card", earliest: "2026-04-05" };
    const trends = buildHomeTrends(input(MARCH, "2026-04-20", rows, [bank, dormant]));
    expect(trends.comparison.state).toBe("shown");
  });

  it("says there is no month before before it says history is partial", () => {
    const onlyMarch = rows.filter((r) => r.date >= "2026-03-01");
    const partial = { credentialId: "card", earliest: "2026-03-03" };
    const trends = buildHomeTrends(input(MARCH, "2026-03-20", onlyMarch, [partial]));
    expect(trends.comparison).toEqual({ state: "no-history" });
  });
});

describe("buildHomeTrends — a category new this month", () => {
  // A monthly charge: the 20th last month, the 3rd this month.
  const rows = [row("2026-02-20", "transport", -250), row("2026-03-03", "transport", -250)];

  it("judges newness against the whole month before, the change month-to-date", () => {
    const transport = buildHomeTrends(input(MARCH, "2026-03-15", rows)).categories.rows[0];
    expect(transport.change).toEqual({
      previous: 0,
      previousWhole: 250,
      amount: 250,
      percent: null,
    });
  });

  it("has nothing last month when the category truly is new", () => {
    const onlyMarch = [row("2026-02-05", "grocery", -400), rows[1]];
    const transport = buildHomeTrends(input(MARCH, "2026-03-15", onlyMarch)).categories.rows.find(
      (r) => r.categoryId === "transport",
    );
    expect(transport?.change?.previousWhole).toBe(0);
  });
});

describe("buildHomeTrends — month-over-month comparison", () => {
  const rows = [
    row("2026-02-01", "salary", 10000),
    row("2026-02-05", "grocery", -1000),
    row("2026-02-20", "grocery", -3000),
    row("2026-03-01", "salary", 11000),
    row("2026-03-04", "grocery", -1500),
    row("2026-03-12", "transport", -500),
    // Dated ahead of today: listed by the bank, not spent yet.
    row("2026-03-25", "transport", -900),
  ];

  it("compares the current month with last month through the same day", () => {
    const { comparison } = buildHomeTrends(input(MARCH, "2026-03-15", rows));
    expect(comparison).toMatchObject({
      state: "shown",
      basis: "month-to-date",
      previousMonth: FEBRUARY,
      income: { amount: 1000, percent: 10 },
      expenses: { amount: 1000, percent: 100 },
      netSavings: { amount: 0, percent: null },
    });
  });

  it("states the savings rate's change in percentage points", () => {
    const { comparison } = buildHomeTrends(input(MARCH, "2026-03-15", rows));
    // 9,000 of 10,000 saved last month to date, 9,000 of 11,000 this month.
    expect(comparison.state === "shown" && comparison.savingsRate).toBeCloseTo(-8.18, 2);
  });

  it("hides the comparison before the day the insight rules allow it", () => {
    const { comparison } = buildHomeTrends(input(MARCH, "2026-03-06", rows));
    expect(comparison).toEqual({ state: "early", visibleFromDay: 7 });
  });

  it("shows it from that day on", () => {
    const { comparison } = buildHomeTrends(input(MARCH, "2026-03-07", rows));
    expect(comparison.state).toBe("shown");
  });

  it("compares a closed month with the whole month before it", () => {
    const closed = [
      ...rows,
      row("2026-01-10", "grocery", -2000),
      row("2026-01-02", "salary", 9000),
    ];
    const { comparison } = buildHomeTrends(input(FEBRUARY, "2026-03-15", closed));
    expect(comparison).toMatchObject({
      state: "shown",
      basis: "whole-month",
      previousMonth: { year: 2026, month: 1 },
      expenses: { amount: 2000, percent: 100 },
    });
  });

  it("has nothing to compare with when the month before holds no rows", () => {
    const { comparison } = buildHomeTrends(input(FEBRUARY, "2026-03-15", rows));
    expect(comparison).toEqual({ state: "no-history" });
  });

  it("has no rate change when either month's rate is not a figure", () => {
    const noIncome = rows.filter(
      (r) => !(r.categoryId === "salary" && r.date.startsWith("2026-02")),
    );
    const { comparison } = buildHomeTrends(input(MARCH, "2026-03-15", noIncome));
    expect(comparison.state === "shown" && comparison.savingsRate).toBeNull();
  });
});

describe("buildHomeTrends — categories", () => {
  const rows = [
    row("2026-02-03", "grocery", -800),
    row("2026-02-18", "grocery", -400),
    row("2026-02-06", "transport", -300),
    row("2026-02-08", "dining", -250),
    row("2026-03-02", "grocery", -1200),
    row("2026-03-05", "dining", -300),
    // A refund larger than the month's spend: dining nets to a refund.
    row("2026-03-09", "dining", 500),
    row("2026-03-10", "transport", -600),
    row("2026-03-01", "salary", 9000),
  ];

  it("ranks top-level categories under the spend floor, groups summing floored leaves", () => {
    const { categories: list } = buildHomeTrends(input(MARCH, "2026-03-15", rows));
    expect(list.rows.map((r) => [r.categoryId, r.amount])).toEqual([
      ["food", 1200],
      ["transport", 600],
    ]);
    expect(list.rows[0].children.map((c) => [c.categoryId, c.amount])).toEqual([["grocery", 1200]]);
    expect(list.total).toBe(1800);
    expect(list.rows[1].share).toBeCloseTo(1 / 3, 5);
  });

  it("carries each category's twelve-month series, aligned to the months", () => {
    const { categories: list, months } = buildHomeTrends(input(MARCH, "2026-03-15", rows));
    const food = list.rows[0];
    expect(food.series).toHaveLength(months.length);
    expect(food.series.slice(-2)).toEqual([1450, 1200]);
    expect(food.children[0].series.slice(-2)).toEqual([1200, 1200]);
  });

  it("leaves a month with no rows at all out of a category's series, rather than calling it ₪0", () => {
    const { categories: list, months } = buildHomeTrends(input(MARCH, "2026-03-15", rows));
    expect(months[0].hasData).toBe(false);
    expect(list.rows[0].series[0]).toBeNull();
    // A month with rows but none in this category did spend ₪0 on it.
    const salaryOnly = [...rows, row("2026-01-05", "salary", 9000)];
    const january = buildHomeTrends(input(MARCH, "2026-03-15", salaryOnly)).categories.rows[0];
    expect(january.series.at(-3)).toBe(0);
  });

  it("compares each category through the same day of last month", () => {
    const { categories: list } = buildHomeTrends(input(MARCH, "2026-03-15", rows));
    // Last month through the 15th: groceries 800 and dining 250; 1,450 in all.
    expect(list.rows[0].change).toEqual({
      previous: 1050,
      previousWhole: 1450,
      amount: 150,
      percent: expect.any(Number),
    });
    expect(list.rows[0].children[0].change).toMatchObject({ previous: 800, amount: 400 });
    expect(list.rows[1].change).toMatchObject({ previous: 300, amount: 300, percent: 100 });
  });

  it("has no category change while the month-over-month comparison is hidden", () => {
    const { categories: list } = buildHomeTrends(input(MARCH, "2026-03-05", rows));
    expect(list.rows.every((r) => r.change === null)).toBe(true);
  });

  it("leaves a flagged settlement lump out of every category figure", () => {
    const lump = {
      ...row("2026-03-11", "transport", -5000),
      reconciliationRole: "settlement_lump",
    };
    const { categories: list, totals } = buildHomeTrends(
      input(MARCH, "2026-03-15", [...rows, lump as HomeTrendRow]),
    );
    expect(list.rows.find((r) => r.categoryId === "transport")?.amount).toBe(600);
    // Month totals stay type-driven.
    expect(totals.expenses).toBe(6600);
  });
});

describe("buildHomeTrends — quiet categories", () => {
  const rows = [
    row("2026-02-04", "grocery", -900),
    row("2026-02-21", "transport", -350),
    row("2026-03-02", "grocery", -700),
  ];

  it("lists nothing quiet through day 10 of a running month", () => {
    expect(buildHomeTrends(input(MARCH, "2026-03-10", rows)).quiet).toEqual([]);
  });

  it("lists top-level categories that spent last month but nothing yet, from day 11", () => {
    expect(buildHomeTrends(input(MARCH, "2026-03-11", rows)).quiet).toEqual([
      { categoryId: "transport", name: "תחבורה", color: "#14b8a6", icon: "Bus", previous: 350 },
    ]);
  });

  it("lists them for a closed month too", () => {
    const closed = [...rows, row("2026-01-09", "transport", -120)];
    const { quiet } = buildHomeTrends(input(FEBRUARY, "2026-03-11", closed));
    expect(quiet).toEqual([]);
    const { quiet: marchQuiet } = buildHomeTrends(
      input({ year: 2026, month: 3 }, "2026-04-02", rows),
    );
    expect(marchQuiet.map((q) => q.categoryId)).toEqual(["transport"]);
  });
});

describe("buildHomeTrends — a running month compared through the data day (#415)", () => {
  // The ticket's example: the last sync on 4 December, today the 14th.
  const DECEMBER = { year: 2026, month: 12 };
  const NOVEMBER = { year: 2026, month: 11 };
  const TODAY = "2026-12-14";
  const SYNCED_4TH: SyncDay = { israelDay: "2026-12-04" };
  const rows = [
    row("2026-11-02", "grocery", -300),
    row("2026-11-04", "dining", -120),
    row("2026-11-07", "transport", -1230),
    row("2026-11-09", "salary", 9400),
    row("2026-12-02", "grocery", -400),
    row("2026-12-04", "dining", -60),
  ];
  const trendsOf = (extra: HomeTrendRow[] = [], syncDay: SyncDay | null = SYNCED_4TH) =>
    buildHomeTrends(input(DECEMBER, TODAY, [...rows, ...extra], ALL_HISTORY, syncDay));

  it("compares both months through the data day, naming the days compared", () => {
    expect(trendsOf().comparison).toMatchObject({
      state: "shown",
      basis: "month-to-date",
      comparedThrough: 4,
      previousMonth: NOVEMBER,
      // ₪460 against ₪420 over 1–4 November: about 10% more.
      expenses: { amount: 40, percent: expect.closeTo(9.52, 2) },
      // Neither month has income in those days: no change to judge.
      income: { amount: 0, percent: null },
      netSavings: { amount: -40, percent: expect.closeTo(-9.52, 2) },
      savingsRate: null,
    });
  });

  it("compares each category over the same days", () => {
    const food = trendsOf().categories.rows.find((r) => r.categoryId === "food");
    expect(food?.change).toEqual({
      previous: 420,
      previousWhole: 420,
      amount: 40,
      percent: expect.closeTo(9.52, 2),
    });
  });

  it("counts a row after the data day in the month's figures but compares it with nothing", () => {
    // A fresher institution's row, dated after the oldest sync's day.
    const {
      totals,
      comparison,
      categories: list,
    } = trendsOf([row("2026-12-08", "transport", -300)]);
    expect(totals.expenses).toBe(760);
    expect(comparison).toMatchObject({ expenses: { amount: 40 } });
    const transport = list.rows.find((r) => r.categoryId === "transport");
    expect(transport?.amount).toBe(300);
    expect(transport?.change).toMatchObject({ previous: 0, amount: 0, previousWhole: 1230 });
  });

  it("is not held back by a credential whose history starts after the data day", () => {
    const freshCard = [...ALL_HISTORY, { credentialId: "card", earliest: "2026-12-08" }];
    const { comparison } = buildHomeTrends(input(DECEMBER, TODAY, rows, freshCard, SYNCED_4TH));
    expect(comparison.state).toBe("shown");
  });

  it("keeps the calendar day for when the comparison shows", () => {
    const early = buildHomeTrends(input(DECEMBER, "2026-12-06", rows, ALL_HISTORY, SYNCED_4TH));
    expect(early.comparison).toEqual({ state: "early", visibleFromDay: 7 });
  });

  it("counts the quiet categories' threshold in data days", () => {
    // Transport spent in November and nothing yet in December.
    expect(trendsOf().quiet).toEqual([]);
    const later = buildHomeTrends(
      input(DECEMBER, "2026-12-16", rows, ALL_HISTORY, { israelDay: "2026-12-14" }),
    );
    expect(later.quiet.map((q) => q.categoryId)).toEqual(["transport"]);
  });

  it("names no days and compares through today when the sync is today", () => {
    const { comparison } = trendsOf([], { israelDay: TODAY });
    expect(comparison).toMatchObject({ expenses: { amount: -1190 } });
    expect(JSON.stringify(comparison)).not.toContain("comparedThrough");
  });

  it("compares a month with no data day yet as before: through today", () => {
    const asBefore = JSON.stringify(trendsOf([], { israelDay: TODAY }));
    expect(JSON.stringify(trendsOf([], { israelDay: "2026-11-28" }))).toBe(asBefore);
    expect(JSON.stringify(trendsOf([], null))).toBe(asBefore);
  });

  it("leaves a closed month's comparison whole, whatever the sync", () => {
    const closed = (syncDay: SyncDay) =>
      JSON.stringify(buildHomeTrends(input(NOVEMBER, TODAY, rows, ALL_HISTORY, syncDay)));
    expect(closed(SYNCED_4TH)).toBe(closed({ israelDay: TODAY }));
  });
});

describe("buildHomeTrends — a sync on today changes nothing (#415)", () => {
  // Generated invented months, their days drawn from a fixed list.
  const DAYS = [1, 2, 4, 5, 6, 7, 8, 9, 14, 16, 17, 18, 21, 22, 23, 24, 25, 27, 28];
  const LEAVES = ["grocery", "dining", "transport", "salary", "fund"];
  const AMOUNTS = [50, 100, 250, 400, 600, 1000, 2500];
  const pad = (n: number) => String(n).padStart(2, "0");

  function world(seed: number) {
    let s = seed;
    const next = () => {
      s = (s * 1103515245 + 12345) % 2147483648;
      return s / 2147483648;
    };
    const pick = <T>(xs: readonly T[]) => xs[Math.floor(next() * xs.length)];
    const monthAt = (index: number) => ({ year: Math.floor(index / 12), month: (index % 12) + 1 });
    const todayIndex = 2026 * 12 + Math.floor(next() * 12);
    const todayMonth = monthAt(todayIndex);
    const today = `${todayMonth.year}-${pad(todayMonth.month)}-${pad(pick(DAYS))}`;
    const rows: HomeTrendRow[] = [];
    for (let back = 0; back < 14; back++) {
      const m = monthAt(todayIndex - back);
      for (let i = Math.floor(next() * 9); i > 0; i--) {
        const leaf = pick(LEAVES);
        const sign = leaf === "salary" || next() < 0.1 ? 1 : -1;
        rows.push(row(`${m.year}-${pad(m.month)}-${pad(pick(DAYS))}`, leaf, sign * pick(AMOUNTS)));
      }
    }
    return { selected: monthAt(todayIndex - pick([0, 0, 0, 1, 2, 11])), today, rows };
  }

  it("draws every figure and caption field as the comparison through today did", () => {
    for (let seed = 1; seed <= 300; seed++) {
      const { selected, today, rows } = world(seed);
      const asOf = (syncDay: SyncDay | null) =>
        JSON.stringify(buildHomeTrends(input(selected, today, rows, ALL_HISTORY, syncDay)));
      // No data day is the path every month took before #415: through today.
      expect(asOf({ israelDay: today }), `seed ${seed}`).toBe(asOf(null));
    }
  });
});
