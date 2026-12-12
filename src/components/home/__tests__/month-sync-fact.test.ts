import { describe, it, expect } from "vitest";
import {
  INITIAL_MONTH_LOAD,
  monthLoadReducer,
  monthLoadView,
  settleAction,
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
import { failedBehind, type SectionLoad } from "@/components/home/sections/load";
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
const request = (seq: number, key: string, revision?: string): MonthLoadAction<Load> => ({
  type: "request",
  seq,
  key,
  revision,
});
const answer = (
  seq: number,
  key: string,
  outlook: OutlookResponse,
  at = seq,
): MonthLoadAction<Load> => ({
  type: "settle",
  seq,
  key,
  result: { ok: true, data: { outlook } },
  at,
});
const failure = (seq: number, key: string, at = seq): MonthLoadAction<Load> => ({
  type: "settle",
  seq,
  key,
  result: { ok: false },
  at,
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
  const outlookBefore = [request(1, "2026-12"), answer(1, "2026-12", thin(), 2)];
  const sectionBefore = [request(1, "2026-12", "0"), answer(1, "2026-12", thin(), 3)];
  const outlookReread = [...outlookBefore, request(2, "2026-12")];
  const outlookAnswers = [...outlookReread, answer(2, "2026-12", synced, 6)];
  const sectionReread = [...sectionBefore, request(2, "2026-12", "1")];
  const WANTS = { key: "2026-12", revision: "1" };

  const draws = (
    outlook: MonthLoadAction<Load>[],
    section: MonthLoadAction<Load>[],
    wanted?: { key: string; revision: string },
  ) => {
    const outlookView = monthLoadView(run(...outlook));
    const read = monthLoadView(run(...section), wanted);
    return sectionFigures(sectionFact(monthSyncFact(outlookView), outlookView.dataAt, read), DEC);
  };
  const NEW_FACT = { kind: "show", notSynced: null };
  const OLD_FACT = { kind: "show", notSynced: NOT_SYNCED };

  it("holds the skeleton when a sync settles and the outlook answers before the section's read", () => {
    expect(draws(outlookAnswers, sectionReread, WANTS)).toEqual({ kind: "wait" });
  });

  it("shows the new fact once the section's read lands", () => {
    const landed = [...sectionReread, answer(2, "2026-12", synced, 7)];
    expect(draws(outlookAnswers, landed, WANTS)).toEqual(NEW_FACT);
  });

  it("holds a re-read that begins after the outlook answered (a first sync driven elsewhere ends)", () => {
    // The section's request is dispatched only after the outlook's answer (clock 6).
    const late = [...sectionBefore, request(2, "2026-12", "1")];
    expect(draws(outlookAnswers, late, WANTS)).toEqual({ kind: "wait" });
    const landed = [...late, answer(2, "2026-12", synced, 8)];
    expect(draws(outlookAnswers, landed, WANTS)).toEqual(NEW_FACT);
  });

  it("holds in the render that wants a new revision, before its request is dispatched", () => {
    const settled = monthLoadView(run(...sectionBefore));
    expect(settled.pending).toBe(false);
    expect(draws(outlookAnswers, sectionBefore, { key: "2026-12", revision: "0" })).toEqual(
      NEW_FACT,
    );
    expect(draws(outlookAnswers, sectionBefore, WANTS)).toEqual({ kind: "wait" });
  });

  it("is pending in the first render of a load that has asked for nothing yet", () => {
    expect(monthLoadView(INITIAL_MONTH_LOAD, WANTS).pending).toBe(true);
    expect(monthLoadView(INITIAL_MONTH_LOAD).pending).toBe(false);
  });

  it("keeps the old fact with the old data when the outlook's re-read failed", () => {
    const failed = [...outlookReread, failure(2, "2026-12", 6)];
    expect(draws(failed, sectionReread, WANTS)).toEqual(OLD_FACT);
  });

  it("keeps the old fact with the old data while both are still pending", () => {
    expect(draws(outlookReread, sectionReread, WANTS)).toEqual(OLD_FACT);
  });

  it("shows as before when the outlook re-reads alone and no section read is pending", () => {
    expect(draws(outlookAnswers, sectionBefore, { key: "2026-12", revision: "0" })).toEqual(
      NEW_FACT,
    );
  });

  it("draws new data under the old fact when the section's read lands first", () => {
    // The not-synced line stands in place of the new list until the outlook
    // answers: no figure is drawn from the wrong side of the sync.
    const landed = [...sectionReread, answer(2, "2026-12", synced, 5)];
    expect(draws(outlookReread, landed, WANTS)).toEqual(OLD_FACT);
  });

  it("leaves first load and a month switch to the existing hold", () => {
    const outlook = monthLoadView(run(...outlookBefore));
    const first = monthLoadView(run(request(1, "2026-12")));
    expect(sectionFact("synced", outlook.dataAt, first)).toBe("synced");
    const switched = monthLoadView(run(...sectionBefore, request(2, "2026-11", "1")));
    expect(sectionFact("synced", outlook.dataAt, switched)).toBe("synced");
  });

  it("holds after a quick December, November, December before November's read lands", () => {
    const back = [...sectionBefore, request(2, "2026-11", "1"), request(3, "2026-12", "2")];
    const read = monthLoadView(run(...back));
    expect(read).toMatchObject({ current: true, pending: true });
    expect(sectionFact("synced", 6, read)).toBe("unknown");
  });

  describe("a section re-read that failed", () => {
    const failedRead = [...sectionReread, failure(2, "2026-12", 8)];
    const asSection = (actions: MonthLoadAction<Load>[]): SectionLoad<Load> => {
      const view = monthLoadView(run(...actions));
      return {
        data: view.current ? view.data : null,
        last: view.data,
        failed: view.current ? false : view.failed,
        pending: view.pending,
        current: view.current,
        readFailed: view.failed,
        dataAt: view.dataAt,
        retry: () => {},
      };
    };

    it("draws its error with a retry when its data is older than the outlook's answer", () => {
      expect(failedBehind(asSection(failedRead), 6)).toMatchObject({ data: null, failed: true });
    });

    it("keeps its data on screen when that data is not older than the outlook's answer", () => {
      const load = failedBehind(asSection(failedRead), 2);
      expect(load.data).not.toBeNull();
      expect(load.failed).toBe(false);
    });

    it("clears once a retry lands", () => {
      const retried = [...failedRead, request(3, "2026-12", "2"), answer(3, "2026-12", synced, 9)];
      const load = failedBehind(asSection(retried), 6);
      expect(load.data).not.toBeNull();
      expect(load.failed).toBe(false);
    });

    it("keeps the error while the retry is pending", () => {
      const retrying = [...failedRead, request(3, "2026-12", "2")];
      expect(failedBehind(asSection(retrying), 6)).toMatchObject({ data: null, failed: true });
    });
  });
});

describe("settleAction", () => {
  it("stamps answers from one clock, so a later answer is newer", () => {
    const first = settleAction(1, "2026-12", { ok: true, data: 1 });
    const second = settleAction(2, "2026-12", { ok: false });
    expect(second.type === "settle" && first.type === "settle" && second.at > first.at).toBe(true);
  });
});
