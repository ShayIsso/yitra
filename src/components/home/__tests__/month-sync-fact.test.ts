import { describe, it, expect } from "vitest";
import {
  INITIAL_MONTH_LOAD,
  monthLoadReducer,
  monthLoadView,
  type MonthLoad,
  type MonthLoadAction,
} from "@/components/home/month-load";
import {
  monthSyncFact,
  notSyncedYetLine,
  sectionFigures,
  type OutlookOf,
  type OutlookResponse,
} from "@/components/home/outlook-view";
import { budgetTileView, merchantsView } from "@/components/home/sections/view";
import {
  categoriesView,
  statTileView,
  yearSlots,
  type StatTilesData,
} from "@/components/home/trends/trends-view";

/**
 * The shown month's sync fact (#375) through the outlook load's real reducer,
 * in the orders the reads can land. All figures invented: today is the 5th of
 * December, and nothing of December has synced unless a case says so.
 */
const NOV = { year: 2026, month: 11 };
const DEC = { year: 2026, month: 12 };
const NOT_SYNCED = notSyncedYetLine(DEC);

type Load = { outlook: OutlookResponse };

const thin = (over: Partial<OutlookOf<"thin-history">> = {}): OutlookResponse => ({
  state: "thin-history",
  spent: 0,
  asOf: "2026-11-26T06:00:00.000Z",
  stale: true,
  dataDay: null,
  anySyncedThisMonth: false,
  ...over,
});
const synced = thin({ dataDay: 4, anySyncedThisMonth: true, stale: false });
const november: OutlookResponse = {
  state: "closed",
  income: 14000,
  expenses: 9000,
  net: 5000,
  target: null,
  overBy: null,
  asOf: "2026-11-26T06:00:00.000Z",
  stale: true,
  mayBeIncomplete: false,
};

function run(...actions: MonthLoadAction<Load>[]): MonthLoad<Load> {
  return actions.reduce(monthLoadReducer<Load>, INITIAL_MONTH_LOAD as MonthLoad<Load>);
}
const request = (seq: number, key: string): MonthLoadAction<Load> => ({
  type: "request",
  seq,
  key,
});
const answer = (seq: number, key: string, outlook: OutlookResponse): MonthLoadAction<Load> => ({
  type: "settle",
  seq,
  key,
  result: { ok: true, data: { outlook } },
});
const failure = (seq: number, key: string): MonthLoadAction<Load> => ({
  type: "settle",
  seq,
  key,
  result: { ok: false },
});
const figuresAfter = (...actions: MonthLoadAction<Load>[]) =>
  sectionFigures(monthSyncFact(monthLoadView(run(...actions))), DEC);

// December's empty month, as the trends and budgets reads would answer it.
const trends: StatTilesData = {
  totals: { income: 0, expenses: 0, netSavings: 0, investment: 0, savingsRate: null },
  months: [
    {
      year: 2026,
      month: 12,
      income: 0,
      expenses: 0,
      netSavings: 0,
      investment: 0,
      savingsRate: null,
      hasData: false,
    },
  ],
  selectedIndex: 0,
  comparison: { state: "early", visibleFromDay: 7 },
};
const pace = {
  limit: 900,
  spent: 0,
  spentFraction: 0,
  elapsedFraction: 0.16,
  verdict: "on-pace",
} as const;

describe("monthSyncFact and sectionFigures (#375)", () => {
  it("holds the figures while the month's outlook has not answered, whatever answered first", () => {
    expect(monthSyncFact(monthLoadView(run(request(1, "2026-12"))))).toBe("unknown");
    expect(figuresAfter(request(1, "2026-12"))).toEqual({ kind: "wait" });
  });

  it("then says the month isn't synced, in the tiles and the budgets", () => {
    const figures = figuresAfter(request(1, "2026-12"), answer(1, "2026-12", thin()));
    expect(figures).toEqual({ kind: "show", notSynced: NOT_SYNCED });
    if (figures.kind !== "show") throw new Error("expected show");
    expect(statTileView("netSavings", trends, figures.notSynced).value).toEqual({
      kind: "unsynced",
      text: NOT_SYNCED,
    });
    expect(budgetTileView(pace, figures.notSynced)).toEqual({
      kind: "unsynced",
      limit: 900,
      text: NOT_SYNCED,
    });
  });

  it("shows the figures once the outlook says the month has synced", () => {
    const figures = figuresAfter(request(1, "2026-12"), answer(1, "2026-12", synced));
    expect(figures).toEqual({ kind: "show", notSynced: null });
    if (figures.kind !== "show") throw new Error("expected show");
    expect(statTileView("netSavings", trends, figures.notSynced).value).toEqual({
      kind: "amount",
      amount: 0,
    });
    expect(budgetTileView(pace, figures.notSynced)).toMatchObject({
      kind: "pace",
      verdict: "on-pace",
    });
  });

  it("shows the figures as before when the outlook read failed with nothing to go on", () => {
    const load = run(request(1, "2026-12"), failure(1, "2026-12"));
    expect(monthSyncFact(monthLoadView(load))).toBe("synced");
    expect(figuresAfter(request(1, "2026-12"), failure(1, "2026-12"))).toEqual({
      kind: "show",
      notSynced: null,
    });
  });

  it("holds the figures on a switch back while the previous month's outlook is still on screen", () => {
    const back = [
      request(1, "2026-12"),
      answer(1, "2026-12", thin()),
      request(2, "2026-11"),
      answer(2, "2026-11", november),
      request(3, "2026-12"),
    ];
    expect(monthSyncFact(monthLoadView(run(...back)))).toBe("unknown");
    expect(figuresAfter(...back)).toEqual({ kind: "wait" });
    expect(figuresAfter(...back, answer(3, "2026-12", thin()))).toEqual({
      kind: "show",
      notSynced: NOT_SYNCED,
    });
  });

  it("reads a closed month as synced", () => {
    expect(
      sectionFigures(
        monthSyncFact(monthLoadView(run(request(1, "2026-11"), answer(1, "2026-11", november)))),
        NOV,
      ),
    ).toEqual({ kind: "show", notSynced: null });
  });

  it("keeps the month's own answer through a re-read of it, failed or still pending", () => {
    const unsynced = [request(1, "2026-12"), answer(1, "2026-12", thin())];
    expect(monthSyncFact(monthLoadView(run(...unsynced, request(2, "2026-12"))))).toBe("unsynced");
    expect(
      monthSyncFact(monthLoadView(run(...unsynced, request(2, "2026-12"), failure(2, "2026-12")))),
    ).toBe("unsynced");
  });

  describe("categories, top merchants and the 12-month chart (#392)", () => {
    // A row a bank listed ahead, so only the flag can tell the month apart.
    const categories = { categories: { total: 0, rows: [] }, quiet: [] };
    const merchants = [{ merchant: "חשמל לדוגמה", amount: 250 }];
    const surfaces = (notSynced: string | null) => ({
      categories: categoriesView(categories, notSynced).kind,
      merchants: merchantsView(merchants, notSynced).kind,
      slot: yearSlots(trends.months, trends.selectedIndex, notSynced)[0].kind,
    });

    it("waits as their skeletons until the month's outlook answers, then says the month isn't synced", () => {
      expect(figuresAfter(request(1, "2026-12"))).toEqual({ kind: "wait" });
      const figures = figuresAfter(request(1, "2026-12"), answer(1, "2026-12", thin()));
      if (figures.kind !== "show") throw new Error("expected show");
      expect(surfaces(figures.notSynced)).toEqual({
        categories: "unsynced",
        merchants: "unsynced",
        slot: "unsynced",
      });
    });

    it("draws them as before once the outlook says the month has synced", () => {
      const figures = figuresAfter(request(1, "2026-12"), answer(1, "2026-12", synced));
      if (figures.kind !== "show") throw new Error("expected show");
      expect(surfaces(figures.notSynced)).toEqual({
        categories: "list",
        merchants: "list",
        slot: "figures",
      });
    });

    it("holds them on a switch back to the running month, so no empty state flashes", () => {
      const back = [
        request(1, "2026-12"),
        answer(1, "2026-12", thin()),
        request(2, "2026-11"),
        answer(2, "2026-11", november),
        request(3, "2026-12"),
      ];
      expect(figuresAfter(...back)).toEqual({ kind: "wait" });
    });
  });
});
