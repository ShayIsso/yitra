import { describe, it, expect } from "vitest";
import {
  INITIAL_MONTH_LOAD,
  monthLoadReducer,
  monthLoadView,
  type MonthLoad,
  type MonthLoadAction,
} from "@/components/home/month-load";
import {
  dataAge,
  drawnData,
  monthSyncFact,
  notSyncedYetLine,
  sectionFact,
  sectionFigures,
  type OutlookOf,
  type OutlookResponse,
} from "@/components/home/outlook-view";
import { failedBehind, sectionLoadOf } from "@/components/home/sections/load";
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
  generation = 0,
): MonthLoadAction<Load> => ({
  type: "settle",
  seq,
  key,
  result: { ok: true, data: { outlook } },
  generation,
});
const failure = (seq: number, key: string, generation = 0): MonthLoadAction<Load> => ({
  type: "settle",
  seq,
  key,
  result: { ok: false },
  generation,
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

describe("a section's data against the outlook's generation (#410)", () => {
  // The screen starts at generation 0. A sync or a target save raises it to 1
  // (a second quick one to 2). Data is tagged with the generation it was
  // requested under; the outlook's answer with the one current when it landed.
  const DECEMBER = "2026-12";
  const NEW_FACT = { kind: "show", notSynced: null };
  const OLD_FACT = { kind: "show", notSynced: NOT_SYNCED };
  const at0 = (): MonthLoadAction<Load>[] => [
    request(1, DECEMBER, "0"),
    answer(1, DECEMBER, thin(), 0),
  ];
  const outlookBefore = at0();
  const sectionBefore = at0();
  const reread = (revision: string) => request(2, DECEMBER, revision);
  /** The outlook answered the generation-1 re-read (as synced). */
  const outlookAnswers1 = [...outlookBefore, reread("1"), answer(2, DECEMBER, synced, 1)];
  const sectionReread1 = [...sectionBefore, reread("1")];
  const sectionLanded1 = [...sectionReread1, answer(2, DECEMBER, synced, 1)];
  const WANTS_1 = { key: DECEMBER, revision: "1" };

  const age = (
    outlook: MonthLoadAction<Load>[],
    section: MonthLoadAction<Load>[],
    wanted?: { key: string; revision: string },
  ) =>
    dataAge(monthLoadView(run(...outlook)).dataGeneration, monthLoadView(run(...section), wanted));
  const draws = (
    outlook: MonthLoadAction<Load>[],
    section: MonthLoadAction<Load>[],
    wanted?: { key: string; revision: string },
  ) =>
    sectionFigures(
      sectionFact(monthSyncFact(monthLoadView(run(...outlook))), age(outlook, section, wanted)),
      DEC,
    );
  const sectionOf = (
    section: MonthLoadAction<Load>[],
    wanted?: { key: string; revision: string },
  ) => sectionLoadOf(monthLoadView(run(...section), wanted), () => {});

  describe("the order the ticket describes (1)", () => {
    it("keeps the old data with the old fact until the outlook answers", () => {
      const outlookPending = [...outlookBefore, reread("1")];
      expect(draws(outlookPending, sectionReread1, WANTS_1)).toEqual(OLD_FACT);
    });

    it("holds the skeleton once the outlook answers, until the section lands", () => {
      expect(draws(outlookAnswers1, sectionReread1, WANTS_1)).toEqual({ kind: "wait" });
    });

    it("shows the new data with the new fact when the section lands", () => {
      expect(draws(outlookAnswers1, sectionLanded1, WANTS_1)).toEqual(NEW_FACT);
    });
  });

  it("holds from the render that sets a sectionsNudge alone (2)", () => {
    // The outlook's loader saw a first sync elsewhere end: its answer is tagged
    // generation 1 and the sections' revision moves with the nudge, before
    // their request is dispatched.
    const outlook = [...outlookBefore, request(2, DECEMBER, "0"), answer(2, DECEMBER, synced, 1)];
    expect(age(outlook, sectionBefore, WANTS_1)).toBe("held");
    expect(draws(outlook, sectionBefore, WANTS_1)).toEqual({ kind: "wait" });
  });

  it("holds when a version bump and a sectionsNudge land in one batch (3)", () => {
    // The outlook's answer to the older request is tagged with the new generation, 2.
    const outlook = [...outlookBefore, reread("1"), answer(2, DECEMBER, synced, 2)];
    const section = [...sectionBefore, reread("2")];
    expect(age(outlook, section, { key: DECEMBER, revision: "2" })).toBe("held");
    const landed = [...section, answer(2, DECEMBER, synced, 2)];
    expect(draws(outlook, landed, { key: DECEMBER, revision: "2" })).toEqual(NEW_FACT);
  });

  describe("two quick version bumps (4)", () => {
    // The outlook answered generation 1; generation 2 arrives before the section lands.
    const outlook = [
      ...outlookBefore,
      reread("1"),
      answer(2, DECEMBER, synced, 1),
      request(3, DECEMBER, "2"),
    ];
    const section = [...sectionBefore, request(2, DECEMBER, "2")];
    const WANTS_2 = { key: DECEMBER, revision: "2" };

    it("is still held", () => {
      expect(age(outlook, section, WANTS_2)).toBe("held");
    });

    it("draws the error, not the old data, if the second read then fails", () => {
      const failed = [...section, failure(2, DECEMBER, 2)];
      expect(age(outlook, failed, WANTS_2)).toBe("failed");
      expect(failedBehind(sectionOf(failed, WANTS_2), "failed")).toMatchObject({
        data: null,
        failed: true,
      });
    });
  });

  describe("steady state, the outlook having answered last on first load (5)", () => {
    // Outlook and section both at generation 0: nothing is behind.
    it("keeps the figures on screen through a re-read until the outlook answers", () => {
      const outlookPending = [...outlookBefore, reread("1")];
      expect(draws(outlookPending, sectionReread1, WANTS_1)).toEqual(OLD_FACT);
    });

    it("holds only when the outlook answers before the section, until it lands", () => {
      expect(draws(outlookAnswers1, sectionReread1, WANTS_1)).toEqual({ kind: "wait" });
      expect(draws(outlookAnswers1, sectionLanded1, WANTS_1)).toEqual(NEW_FACT);
    });
  });

  it("keeps the data when both re-reads fail: the fact did not move (6)", () => {
    const outlook = [...outlookBefore, reread("1"), failure(2, DECEMBER, 1)];
    const section = [...sectionReread1, failure(2, DECEMBER, 1)];
    expect(age(outlook, section, WANTS_1)).toBe("fresh");
    expect(draws(outlook, section, WANTS_1)).toEqual(OLD_FACT);
    expect(failedBehind(sectionOf(section, WANTS_1), "fresh").data).not.toBeNull();
  });

  it("keeps the old data with the old fact when the outlook's re-read fails, section pending (7)", () => {
    const outlook = [...outlookBefore, reread("1"), failure(2, DECEMBER, 1)];
    expect(draws(outlook, sectionReread1, WANTS_1)).toEqual(OLD_FACT);
  });

  it("draws new data under the old fact when the section lands first (8)", () => {
    // Benign: the old fact is the not-synced line standing in place of the new
    // list, so no figure is drawn across the sync; the outlook's answer then
    // swaps it for the list, which the section already holds.
    const outlookPending = [...outlookBefore, reread("1")];
    expect(age(outlookPending, sectionLanded1, WANTS_1)).toBe("fresh");
    expect(draws(outlookPending, sectionLanded1, WANTS_1)).toEqual(OLD_FACT);
  });

  it("draws the live fact on an outlook-only re-read, a poll or a hero retry (9)", () => {
    const afterSync = [...outlookAnswers1];
    const polled = [...afterSync, request(3, DECEMBER, "1:poll"), answer(3, DECEMBER, synced, 1)];
    expect(age(polled, sectionLanded1, WANTS_1)).toBe("fresh");
    expect(draws(polled, sectionLanded1, WANTS_1)).toEqual(NEW_FACT);
  });

  it("is as on main after a quick December, November, December (10)", () => {
    const back = [...sectionBefore, request(2, "2026-11", "0"), request(3, DECEMBER, "0")];
    const view = monthLoadView(run(...back));
    expect(view).toMatchObject({ current: true, pending: true });
    expect(age(outlookBefore, back)).toBe("fresh");
    // And a generation-1 outlook answer waiting on that same behind data holds, as it should.
    expect(age(outlookAnswers1, back)).toBe("held");
  });

  describe("first load and a month switch (11)", () => {
    it("never hold on first load: nothing has arrived", () => {
      const first = [request(1, DECEMBER, "0")];
      expect(age(outlookAnswers1, first, { key: DECEMBER, revision: "0" })).toBe("fresh");
    });

    it("never hold another month's data, however new the outlook's answer", () => {
      const switched = [...sectionBefore, request(2, "2026-11", "1")];
      expect(monthLoadView(run(...switched)).current).toBe(false);
      expect(age(outlookAnswers1, switched, { key: "2026-11", revision: "1" })).toBe("fresh");
    });

    it("is pending in the first render of a load, and when only the key differs", () => {
      expect(monthLoadView(INITIAL_MONTH_LOAD, WANTS_1).pending).toBe(true);
      expect(monthLoadView(INITIAL_MONTH_LOAD).pending).toBe(false);
      const settled = monthLoadView(run(...sectionBefore), { key: DECEMBER, revision: "0" });
      expect(settled.pending).toBe(false);
      expect(monthLoadView(run(...sectionBefore), { key: "2026-11", revision: "0" }).pending).toBe(
        true,
      );
    });
  });

  describe("a section's own retry (12)", () => {
    // Generation 1 was answered by the outlook; the section's read of it failed.
    const failedRead = [...sectionReread1, failure(2, DECEMBER, 1)];

    it("draws the error with a retry for failed data behind the outlook", () => {
      expect(age(outlookAnswers1, failedRead, WANTS_1)).toBe("failed");
      expect(failedBehind(sectionOf(failedRead, WANTS_1), "failed")).toMatchObject({
        data: null,
        failed: true,
        pending: false,
      });
    });

    it("keeps the error, retrying, while the retry is pending (the attempt does not move the generation)", () => {
      const retrying = [...failedRead, request(3, DECEMBER, "1:1")];
      const wanted = { key: DECEMBER, revision: "1:1" };
      expect(age(outlookAnswers1, retrying, wanted)).toBe("failed");
      expect(failedBehind(sectionOf(retrying, wanted), "failed")).toMatchObject({
        failed: true,
        pending: true,
      });
    });

    it("clears when the retry lands, tagged with the same generation", () => {
      const landed = [...failedRead, request(3, DECEMBER, "1:1"), answer(3, DECEMBER, synced, 1)];
      const wanted = { key: DECEMBER, revision: "1:1" };
      expect(age(outlookAnswers1, landed, wanted)).toBe("fresh");
      expect(failedBehind(sectionOf(landed, wanted), "fresh").data).not.toBeNull();
    });

    it("draws the error again, enabled, when the retry fails", () => {
      const failedAgain = [...failedRead, request(3, DECEMBER, "1:1"), failure(3, DECEMBER, 1)];
      const wanted = { key: DECEMBER, revision: "1:1" };
      expect(age(outlookAnswers1, failedAgain, wanted)).toBe("failed");
      expect(failedBehind(sectionOf(failedAgain, wanted), "failed")).toMatchObject({
        failed: true,
        pending: false,
      });
    });
  });

  it("keeps the data of a section behind the outlook whose latest read did not fail", () => {
    // Settled fine at generation 0 while the outlook answered 1, and no re-read has begun.
    const wanted = { key: DECEMBER, revision: "0" };
    expect(age(outlookAnswers1, sectionBefore, wanted)).toBe("fresh");
    expect(failedBehind(sectionOf(sectionBefore, wanted), "fresh").data).not.toBeNull();
  });

  describe("the trends block's mapping", () => {
    it("draws no data for failed behind data, its own data otherwise", () => {
      const failedRead = [...sectionReread1, failure(2, DECEMBER, 1)];
      const view = monthLoadView(run(...failedRead), WANTS_1);
      expect(drawnData(view, "failed")).toBeNull();
      expect(drawnData(view, "fresh")).not.toBeNull();
      expect(
        drawnData(monthLoadView(run(...sectionBefore, request(2, "2026-11", "0"))), "fresh"),
      ).toBeNull();
    });
  });
});
