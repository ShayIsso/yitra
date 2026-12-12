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
  sectionFact,
  sectionFigures,
  type OutlookOf,
  type OutlookResponse,
} from "@/components/home/outlook-view";
import { budgetTileView, merchantsView } from "@/components/home/sections/view";
import {
  categoriesView,
  statTileView,
  yearChartView,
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
    // December's reads answered before its outlook: an empty month, so the
    // empty states are what would flash.
    const categories = { categories: { total: 0, rows: [] }, quiet: [], selectedIndex: 0 };
    const surfacesAfter = (...actions: MonthLoadAction<Load>[]) => {
      const figures = figuresAfter(...actions);
      const chart = yearChartView(figures, trends);
      return {
        categories: categoriesView(figures, categories).kind,
        merchants: merchantsView(figures, []).kind,
        slot: chart.kind === "show" ? chart.slots[0].kind : chart.kind,
      };
    };
    const all = (kind: string, slot = kind) => ({ categories: kind, merchants: kind, slot });

    it("waits as their skeletons until the month's outlook answers, then says the month isn't synced", () => {
      expect(surfacesAfter(request(1, "2026-12"))).toEqual(all("wait"));
      expect(surfacesAfter(request(1, "2026-12"), answer(1, "2026-12", thin()))).toEqual(
        all("unsynced"),
      );
    });

    it("draws them as before once the outlook says the month has synced", () => {
      expect(surfacesAfter(request(1, "2026-12"), answer(1, "2026-12", synced))).toEqual(
        all("list", "figures"),
      );
    });

    it("holds them on a switch back to the running month, so no empty state flashes", () => {
      const back = [
        request(1, "2026-12"),
        answer(1, "2026-12", thin()),
        request(2, "2026-11"),
        answer(2, "2026-11", november),
        request(3, "2026-12"),
      ];
      expect(surfacesAfter(...back)).toEqual(all("wait"));
      expect(surfacesAfter(...back, answer(3, "2026-12", thin()))).toEqual(all("unsynced"));
    });
  });
});

describe("a section's data older than the outlook answer (#410)", () => {
  // December had not synced. `at` is the load clock: the outlook answered at 2
  // and a section at 3. Then the data under the screen changes.
  const stamp = (at: number, action: MonthLoadAction<Load>): MonthLoadAction<Load> => ({
    ...action,
    at,
  });
  const outlookBefore = [stamp(1, request(1, "2026-12")), stamp(2, answer(1, "2026-12", thin()))];
  const sectionBefore = [stamp(1, request(1, "2026-12")), stamp(3, answer(1, "2026-12", thin()))];
  const outlookReread = [...outlookBefore, stamp(4, request(2, "2026-12"))];
  const sectionReread = [...sectionBefore, stamp(5, request(2, "2026-12"))];
  const outlookAnswers = [...outlookReread, stamp(6, answer(2, "2026-12", synced))];
  const figuresOf = (outlook: MonthLoadAction<Load>[], section: MonthLoadAction<Load>[]) => {
    const view = monthLoadView(run(...outlook));
    const read = monthLoadView(run(...section));
    return sectionFigures(sectionFact(monthSyncFact(view), view, read), DEC);
  };
  const NEW_FACT = { kind: "show", notSynced: null };
  const OLD_FACT = { kind: "show", notSynced: NOT_SYNCED };

  it("holds the skeleton when a sync settles and the outlook answers before the section's read", () => {
    expect(figuresOf(outlookAnswers, sectionReread)).toEqual({ kind: "wait" });
  });

  it("shows the new fact once the section's read lands", () => {
    const landed = [...sectionReread, stamp(7, answer(2, "2026-12", synced))];
    expect(figuresOf(outlookAnswers, landed)).toEqual(NEW_FACT);
  });

  it("holds a re-read that begins after the outlook answered (a first sync driven elsewhere ends)", () => {
    const late = [...sectionBefore, stamp(7, request(2, "2026-12"))];
    expect(figuresOf(outlookAnswers, late)).toEqual({ kind: "wait" });
    const landed = [...late, stamp(8, answer(2, "2026-12", synced))];
    expect(figuresOf(outlookAnswers, landed)).toEqual(NEW_FACT);
  });

  it("keeps the old fact with the old data when the outlook's re-read failed", () => {
    const failed = [...outlookReread, stamp(6, failure(2, "2026-12"))];
    expect(figuresOf(failed, sectionReread)).toEqual(OLD_FACT);
  });

  it("keeps the old fact with the old data while both are still pending", () => {
    expect(figuresOf(outlookReread, sectionReread)).toEqual(OLD_FACT);
  });

  it("shows as before when the outlook re-reads alone and no section read is pending", () => {
    expect(figuresOf(outlookAnswers, sectionBefore)).toEqual(NEW_FACT);
  });

  it("leaves first load and a month switch to the existing hold", () => {
    const outlook = monthLoadView(run(...outlookBefore));
    const first = monthLoadView(run(request(1, "2026-12")));
    expect(sectionFact("synced", outlook, first)).toBe("synced");
    const switched = monthLoadView(run(...sectionBefore, stamp(5, request(2, "2026-11"))));
    expect(sectionFact("synced", outlook, switched)).toBe("synced");
  });
});
