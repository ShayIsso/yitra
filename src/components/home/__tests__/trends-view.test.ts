import { describe, it, expect } from "vitest";
import {
  categoriesView,
  categoryChangeView,
  changeView,
  chartColumns,
  comparisonCaption,
  comparisonLabel,
  rateChangeView,
  sparklinePath,
  statsCaption,
  statTileView,
  STAT_TILE_KEYS,
  yearChartView,
  type StatTilesData,
} from "@/components/home/trends/trends-view";
import type {
  HomeCategoryTrend,
  HomeTrendPoint,
  HomeTrendTotals,
  QuietCategory,
} from "@/lib/reports/home-trends";

const LRM = "‎";

describe("changeView", () => {
  it("tells a rise as a signed percent", () => {
    expect(changeView({ amount: 600, percent: 10 })).toEqual({
      direction: "up",
      label: `${LRM}+10%`,
    });
  });

  it("falls back to signed shekels when there is no percent", () => {
    const view = changeView({ amount: -880, percent: null });
    expect(view.direction).toBe("down");
    expect(view.label).toContain("-880");
    expect(view.label).toContain("₪");
  });

  it("calls an unchanged figure flat", () => {
    expect(changeView({ amount: 0, percent: null })).toEqual({
      direction: "flat",
      label: "ללא שינוי",
    });
  });
});

describe("rateChangeView", () => {
  it("states the savings rate's move in percentage points", () => {
    expect(rateChangeView(-8.2)).toEqual({ direction: "down", label: `${LRM}-8 נק׳` });
  });

  it("calls a move under half a point flat", () => {
    expect(rateChangeView(0.3).direction).toBe("flat");
  });
});

describe("categoryChangeView", () => {
  it("names a category with no spend all last month new, not +∞", () => {
    expect(
      categoryChangeView({ previous: 0, previousWhole: 0, amount: 450, percent: null }),
    ).toEqual({ direction: "flat", label: "חדש" });
  });

  it("never calls a category new that spent last month, even after this date", () => {
    // A monthly charge on the 20th last month, the 3rd this month.
    const view = categoryChangeView({
      previous: 0,
      previousWhole: 250,
      amount: 250,
      percent: null,
    });
    expect(view.label).not.toBe("חדש");
    expect(view.direction).toBe("up");
  });

  it("tells a category's rise like any change", () => {
    expect(
      categoryChangeView({ previous: 300, previousWhole: 300, amount: 300, percent: 100 }),
    ).toMatchObject({ direction: "up" });
  });
});

describe("comparisonCaption", () => {
  it("names the comparison", () => {
    expect(
      comparisonCaption({
        state: "shown",
        basis: "whole-month",
        previousMonth: { year: 2025, month: 12 },
        income: { amount: 0, percent: null },
        expenses: { amount: 0, percent: null },
        netSavings: { amount: 0, percent: null },
        investment: { amount: 0, percent: null },
        savingsRate: null,
      }),
    ).toBe("מול דצמבר");
  });

  it("says there is no month before", () => {
    expect(comparisonCaption({ state: "no-history" })).toBe("אין חודש קודם להשוואה");
  });

  it("says the month before is only partly synced", () => {
    expect(comparisonCaption({ state: "incomplete-history" })).toBe(
      "החודש הקודם לא סונכרן במלואו, אז אין השוואה",
    );
  });

  it("says when the comparison appears", () => {
    expect(comparisonCaption({ state: "early", visibleFromDay: 7 })).toBe(
      "ההשוואה לחודש הקודם תופיע מה־7 בחודש",
    );
  });
});

describe("comparisonLabel", () => {
  it("names the same days of last month for a running month", () => {
    expect(
      comparisonLabel({ basis: "month-to-date", previousMonth: { year: 2026, month: 2 } }),
    ).toBe("אותם ימים בפברואר");
  });

  it("names the whole month before for a closed month", () => {
    expect(
      comparisonLabel({ basis: "whole-month", previousMonth: { year: 2025, month: 12 } }),
    ).toBe("דצמבר");
  });

  it("names the days compared when the comparison stops at the data day", () => {
    const previousMonth = { year: 2026, month: 11 };
    expect(comparisonLabel({ basis: "month-to-date", previousMonth, comparedThrough: 4 })).toBe(
      "1–4 בנובמבר",
    );
    expect(comparisonLabel({ basis: "month-to-date", previousMonth, comparedThrough: 1 })).toBe(
      "1 בנובמבר",
    );
  });

  it("puts the days compared in the stat tiles' caption", () => {
    expect(
      comparisonCaption({
        state: "shown",
        basis: "month-to-date",
        comparedThrough: 4,
        previousMonth: { year: 2026, month: 11 },
        income: { amount: 0, percent: null },
        expenses: { amount: 40, percent: 9.5 },
        netSavings: { amount: -40, percent: -9.5 },
        investment: { amount: 0, percent: null },
        savingsRate: null,
      }),
    ).toBe("מול 1–4 בנובמבר");
  });
});

describe("sparklinePath", () => {
  it("draws the oldest value at the right edge and the newest at the left", () => {
    expect(sparklinePath([0, 10], 100, 20)).toBe("M100,20L0,0");
  });

  it("breaks the line where a value is missing", () => {
    expect(sparklinePath([0, null, 10, 10], 30, 10)).toBe("M30,10M10,0L0,0");
  });

  it("draws a flat series along the middle", () => {
    expect(sparklinePath([5, 5], 10, 10)).toBe("M10,5L0,5");
  });
});

describe("chartColumns", () => {
  const month = (m: number, income: number, expenses: number) => ({
    year: 2026,
    month: m,
    income,
    expenses,
  });

  it("scales income and expenses against the window's largest figure", () => {
    expect(chartColumns([month(1, 10000, 5000), month(2, 8000, 12500)])).toEqual([
      { income: 0.8, expenses: 0.4 },
      { income: 0.64, expenses: 1 },
    ]);
  });

  it("draws no bar for a negative figure (a net-refund month)", () => {
    expect(chartColumns([month(1, 1000, -200)])).toEqual([{ income: 1, expenses: 0 }]);
  });

  it("draws nothing in an empty window", () => {
    expect(chartColumns([month(1, 0, 0)])).toEqual([{ income: 0, expenses: 0 }]);
  });
});

describe("statTileView", () => {
  // All figures invented. The 5th of December; November is the month before.
  const NOT_SYNCED = "עוד לא סונכרנו תנועות מדצמבר";
  const totals = (over: Partial<HomeTrendTotals> = {}): HomeTrendTotals => ({
    income: 0,
    expenses: 0,
    netSavings: 0,
    investment: 0,
    savingsRate: null,
    ...over,
  });
  const point = (month: number, t: HomeTrendTotals, hasData = true): HomeTrendPoint => ({
    ...t,
    year: 2026,
    month,
    hasData,
  });
  const november = totals({
    income: 14000,
    expenses: 9000,
    netSavings: 5000,
    investment: 1000,
    savingsRate: 35.71,
  });
  const data = (
    december: HomeTrendTotals,
    over: Partial<StatTilesData> = {},
    decemberHasData = false,
  ): StatTilesData => ({
    totals: december,
    months: [point(10, november), point(11, november), point(12, december, decemberHasData)],
    selectedIndex: 2,
    comparison: { state: "early", visibleFromDay: 7 },
    ...over,
  });
  const shown: StatTilesData["comparison"] = {
    state: "shown",
    basis: "month-to-date",
    previousMonth: { year: 2026, month: 11 },
    income: { amount: 1400, percent: 10 },
    expenses: { amount: -900, percent: -10 },
    netSavings: { amount: 2300, percent: 46 },
    investment: { amount: 0, percent: 0 },
    savingsRate: 4.2,
  };

  describe("synced: every figure, ₪0 month included", () => {
    it("shows an empty month's ₪0 as a figure, and why its rate has none", () => {
      const empty = data(totals());
      expect(statTileView("netSavings", empty, null)).toEqual({
        value: { kind: "amount", amount: 0 },
        netWithdrawal: false,
        note: null,
        series: [5000, 5000, null],
      });
      expect(statTileView("savingsRate", empty, null)).toEqual({
        value: { kind: "none" },
        netWithdrawal: false,
        note: { kind: "explainer", text: "אין הכנסה בחודש" },
        series: [35.71, 35.71, null],
      });
    });

    it("says a rate with income is not comparable", () => {
      const view = statTileView(
        "savingsRate",
        data(totals({ income: 400, netSavings: -900 })),
        null,
      );
      expect(view.note).toEqual({ kind: "explainer", text: "לא בר השוואה החודש" });
    });

    it("shows the rate and each tile's change once the comparison is shown", () => {
      const synced = data(
        totals({ income: 15400, expenses: 8100, netSavings: 7300, savingsRate: 47.4 }),
        { comparison: shown },
        true,
      );
      expect(statTileView("savingsRate", synced, null)).toMatchObject({
        value: { kind: "rate", rate: 47.4 },
        note: { kind: "change", change: rateChangeView(4.2) },
        series: [35.71, 35.71, 47.4],
      });
      expect(statTileView("expenses", synced, null)).toMatchObject({
        value: { kind: "amount", amount: 8100 },
        note: { kind: "change", change: changeView({ amount: -900, percent: -10 }) },
      });
    });

    it("marks a net withdrawal from investments", () => {
      const view = statTileView("investment", data(totals({ investment: -600 }), {}, true), null);
      expect(view).toMatchObject({ value: { kind: "amount", amount: -600 }, netWithdrawal: true });
    });
  });

  describe("unsynced (#375): no tile reads as a result", () => {
    it.each(STAT_TILE_KEYS)(
      "%s says the month isn't synced yet, with no figure or change",
      (key) => {
        const view = statTileView(key, data(totals(), { comparison: shown }), NOT_SYNCED);
        expect(view.value).toEqual({ kind: "unsynced", text: NOT_SYNCED });
        expect(view.note).toBeNull();
        expect(view.netWithdrawal).toBe(false);
      },
    );

    it("keeps the earlier months' line and leaves the shown month off it", () => {
      const view = statTileView("expenses", data(totals({ expenses: 250 }), {}, true), NOT_SYNCED);
      expect(view.series).toEqual([9000, 9000, null]);
    });

    it("hides rows a bank listed ahead too: the flag decides, not the figures", () => {
      const ahead = data(
        totals({ expenses: 250, netSavings: -250, investment: -600 }),
        { comparison: shown },
        true,
      );
      for (const key of STAT_TILE_KEYS) {
        expect(statTileView(key, ahead, NOT_SYNCED)).toMatchObject({
          value: { kind: "unsynced" },
          note: null,
          netWithdrawal: false,
        });
      }
    });

    it("draws the same figures the day a sync brings the month's rows", () => {
      const synced = data(totals({ income: 400, expenses: 250, netSavings: 150 }), {}, true);
      for (const key of STAT_TILE_KEYS) {
        expect(statTileView(key, synced, null).value.kind).not.toBe("unsynced");
      }
      expect(statTileView("netSavings", synced, null).value).toEqual({
        kind: "amount",
        amount: 150,
      });
    });
  });
});

describe("categoriesView", () => {
  // All figures invented. The 5th of December; November is the month before.
  const NOT_SYNCED = "עוד לא סונכרנו תנועות מדצמבר";
  const row = (amount: number): HomeCategoryTrend => ({
    categoryId: "cat-food",
    name: "מזון לדוגמה",
    color: "#888888",
    icon: "basket",
    amount,
    share: 1,
    series: [400, 400, amount],
    change: null,
    children: [],
  });
  const quiet: QuietCategory[] = [
    {
      categoryId: "cat-gym",
      name: "חדר כושר לדוגמה",
      color: "#888888",
      icon: "barbell",
      previous: 200,
    },
  ];

  const SYNCED = { kind: "show", notSynced: null } as const;
  const UNSYNCED = { kind: "show", notSynced: NOT_SYNCED } as const;
  const empty = { categories: { total: 0, rows: [] }, quiet, selectedIndex: 2 };

  it("waits as the skeleton while the sync fact is unknown or the read hasn't answered", () => {
    expect(categoriesView({ kind: "wait" }, empty)).toEqual({ kind: "wait" });
    expect(categoriesView(SYNCED, null)).toEqual({ kind: "wait" });
    expect(categoriesView(UNSYNCED, null)).toEqual({ kind: "wait" });
  });

  it("is the ranked list and the quiet categories while synced", () => {
    const rows = [row(250)];
    expect(
      categoriesView(SYNCED, { categories: { total: 250, rows }, quiet, selectedIndex: 2 }),
    ).toEqual({
      kind: "list",
      total: 250,
      rows,
      quiet,
      selectedIndex: 2,
    });
  });

  it("keeps a synced month with no spend as the empty list, so its empty state shows", () => {
    expect(categoriesView(SYNCED, empty)).toEqual({
      kind: "list",
      total: 0,
      rows: [],
      quiet,
      selectedIndex: 2,
    });
  });

  it("is the not-synced line alone while unsynced, the quiet categories hidden too", () => {
    expect(categoriesView(UNSYNCED, empty)).toEqual({ kind: "unsynced", text: NOT_SYNCED });
  });

  it("hides rows a bank listed ahead too: the flag decides, not the figures", () => {
    expect(
      categoriesView(UNSYNCED, {
        categories: { total: 250, rows: [row(250)] },
        quiet: [],
        selectedIndex: 2,
      }),
    ).toEqual({ kind: "unsynced", text: NOT_SYNCED });
  });
});

describe("yearChartView", () => {
  // All figures invented. December is the shown month, the window's last.
  const NOT_SYNCED = "עוד לא סונכרנו תנועות מדצמבר";
  const SYNCED = { kind: "show", notSynced: null } as const;
  const UNSYNCED = { kind: "show", notSynced: NOT_SYNCED } as const;
  const point = (month: number, income: number, expenses: number, hasData = true) => ({
    year: 2026,
    month,
    income,
    expenses,
    netSavings: income - expenses,
    investment: 0,
    savingsRate: null,
    hasData,
  });
  const months = [point(10, 16000, 8000), point(11, 8000, 4000), point(12, 0, 250)];

  const slots = (figures: typeof SYNCED | typeof UNSYNCED, ms = months, selectedIndex = 2) => {
    const view = yearChartView(figures, { months: ms, selectedIndex });
    if (view.kind !== "show") throw new Error("expected show");
    return view.slots;
  };

  it("waits as the skeleton while the sync fact is unknown or the read hasn't answered", () => {
    expect(yearChartView({ kind: "wait" }, { months, selectedIndex: 2 })).toEqual({
      kind: "wait",
    });
    expect(yearChartView(SYNCED, null)).toEqual({ kind: "wait" });
    expect(yearChartView(UNSYNCED, null)).toEqual({ kind: "wait" });
  });

  it("draws every month's bars and figures while synced", () => {
    expect(slots(SYNCED)).toEqual([
      { kind: "figures", income: 16000, expenses: 8000, bars: { income: 1, expenses: 0.5 } },
      { kind: "figures", income: 8000, expenses: 4000, bars: { income: 0.5, expenses: 0.25 } },
      { kind: "figures", income: 0, expenses: 250, bars: chartColumns(months)[2] },
    ]);
  });

  it("draws a synced month with no spend as its ₪0 figures", () => {
    const empty = [months[0], months[1], point(12, 0, 0, false)];
    expect(slots(SYNCED, empty)[2]).toEqual({
      kind: "figures",
      income: 0,
      expenses: 0,
      bars: { income: 0, expenses: 0 },
    });
  });

  it("draws no bars in the unsynced month's slot and says why, rows listed ahead included", () => {
    expect(slots(UNSYNCED)[2]).toEqual({ kind: "unsynced", text: NOT_SYNCED });
  });

  it("leaves every other month as it draws while synced", () => {
    expect(slots(UNSYNCED).slice(0, 2)).toEqual(slots(SYNCED).slice(0, 2));
  });

  it("scales from the drawn months only, even where the hidden month holds the largest figure", () => {
    const ahead = [months[0], months[1], point(12, 0, 28000)];
    const without = slots(SYNCED, [months[0], months[1]]);
    expect(slots(UNSYNCED, ahead).slice(0, 2)).toEqual(without);
    expect(slots(UNSYNCED, ahead)[0]).toMatchObject({ bars: { income: 1, expenses: 0.5 } });
  });

  it("is the same view-model as before while the shown month has synced, wherever it sits", () => {
    const ahead = [months[0], months[1], point(12, 0, 28000)];
    expect(slots(SYNCED, ahead)[0]).toMatchObject({
      bars: { income: 16000 / 28000, expenses: 8000 / 28000 },
    });
    expect(slots(SYNCED, ahead, 1)).toEqual(slots(SYNCED, ahead, 2));
  });

  it("draws the drawn months flat when they are all zero and only the hidden one has figures", () => {
    const quiet = [point(10, 0, 0, false), point(11, 0, 0, false), point(12, 0, 28000)];
    expect(slots(UNSYNCED, quiet).slice(0, 2)).toEqual([
      { kind: "figures", income: 0, expenses: 0, bars: { income: 0, expenses: 0 } },
      { kind: "figures", income: 0, expenses: 0, bars: { income: 0, expenses: 0 } },
    ]);
  });

  it("ignores a negative net figure in a drawn month when scaling", () => {
    const refunds = [point(10, 4000, -600), months[1], point(12, 0, 28000)];
    expect(slots(UNSYNCED, refunds).slice(0, 2)).toEqual([
      { kind: "figures", income: 4000, expenses: -600, bars: { income: 0.5, expenses: 0 } },
      { kind: "figures", income: 8000, expenses: 4000, bars: { income: 1, expenses: 0.5 } },
    ]);
  });

  it("hides the shown month's slot wherever it sits in the window", () => {
    expect(slots(UNSYNCED, months, 1).map((s) => s.kind)).toEqual([
      "figures",
      "unsynced",
      "figures",
    ]);
  });
});

describe("statsCaption", () => {
  it("names the comparison, or why there is none, while the month is synced", () => {
    expect(statsCaption({ state: "early", visibleFromDay: 7 }, null)).toBe(
      comparisonCaption({ state: "early", visibleFromDay: 7 }),
    );
  });

  it("says the month isn't synced yet instead of naming a comparison", () => {
    const line = "עוד לא סונכרנו תנועות מדצמבר";
    expect(statsCaption({ state: "no-history" }, line)).toBe(line);
  });
});
