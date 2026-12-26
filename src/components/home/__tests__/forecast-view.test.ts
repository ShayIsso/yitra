import { describe, it, expect } from "vitest";
import {
  axisTicks,
  dayAtOffset,
  forecastGeometry,
  forecastPoint,
  forecastView,
  forecastWording,
  pointKind,
  scrubDay,
  targetDistance,
  thinHistoryNeed,
} from "@/components/home/forecast-view";
import type { ActiveOutlook } from "@/components/home/outlook-view";
import { monthOutlook } from "@/lib/budgets";
import { outlookInput } from "@/lib/budgets/__tests__/recurring-world";

const NOV = { year: 2026, month: 11 };
const TARGET = 5000;

// All figures invented. A 30-day month seen on day 4.
function active(over: Partial<ActiveOutlook> = {}): ActiveOutlook {
  return {
    state: "active",
    target: TARGET,
    spent: 900,
    dueRecurring: 700,
    dueCharges: [],
    remaining: 3400,
    daysLeft: 27,
    perDay: 125.93,
    overBy: null,
    spentOverBy: null,
    dataDay: 4,
    anySyncedThisMonth: true,
    projection: {
      total: 4070,
      actual: [200, 450, 700, 900],
      projected: [900, ...Array.from({ length: 26 }, (_, i) => 1070 + i * 120)],
    },
    crossingDate: null,
    projectionBasis: "this-month-pace",
    asOf: "2026-11-04T08:00:00.000Z",
    stale: false,
    ...over,
  };
}

describe("forecastView", () => {
  it("has nothing to draw without a projection", () => {
    expect(forecastView(active({ projection: null, projectionBasis: null }), NOV)).toBeNull();
  });

  it("places today where the actual series ends and the month where the projection ends", () => {
    expect(forecastView(active(), NOV)).toMatchObject({ today: 4, daysInMonth: 30 });
  });

  it("reads the crossing as a day of the month", () => {
    expect(forecastView(active({ crossingDate: "2026-11-23" }), NOV)?.crossingDay).toBe(23);
  });

  it("has no crossing when the outlook names none", () => {
    expect(forecastView(active(), NOV)?.crossingDay).toBeNull();
  });

  it("is at risk when the projection crosses the target", () => {
    expect(forecastView(active({ crossingDate: "2026-11-23" }), NOV)?.atRisk).toBe(true);
  });

  it("is at risk when the month is already over target", () => {
    expect(forecastView(active({ remaining: -300, overBy: 300 }), NOV)?.atRisk).toBe(true);
  });

  it("is not at risk when the projection stays under the target", () => {
    expect(forecastView(active(), NOV)?.atRisk).toBe(false);
  });

  it("labels a projection based on history as the usual month", () => {
    expect(forecastView(active({ projectionBasis: "usual-month" }), NOV)?.basis).toBe(
      "usual-month",
    );
  });

  it("labels a projection based on this month's pace as a forecast", () => {
    expect(forecastView(active(), NOV)?.basis).toBe("this-month-pace");
  });
});

describe("forecastPoint", () => {
  const view = forecastView(active(), NOV)!;

  it("reads a past day from the actual series", () => {
    expect(forecastPoint(view, 2)).toEqual({ day: 2, amount: 450, kind: "actual" });
  });

  it("reads today from the actual series", () => {
    expect(forecastPoint(view, 4)).toEqual({ day: 4, amount: 900, kind: "actual" });
  });

  it("reads a later day from the projected series", () => {
    expect(forecastPoint(view, 5)).toEqual({ day: 5, amount: 1070, kind: "projected" });
  });

  it("reads the month's last day as where the projection lands", () => {
    expect(forecastPoint(view, 30)).toEqual({ day: 30, amount: 4070, kind: "projected" });
  });
});

describe("scrubDay", () => {
  const view = forecastView(active(), NOV)!;
  const press = (
    key: string,
    mods: Partial<Record<"altKey" | "ctrlKey" | "metaKey" | "shiftKey", boolean>> = {},
  ) => ({
    key,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    ...mods,
  });

  it("moves to a later day on the left arrow, the way time runs in RTL", () => {
    expect(scrubDay(view, 10, press("ArrowLeft"))).toBe(11);
  });

  it("moves to an earlier day on the right arrow", () => {
    expect(scrubDay(view, 10, press("ArrowRight"))).toBe(9);
  });

  it("moves later on up and earlier on down", () => {
    expect([scrubDay(view, 10, press("ArrowUp")), scrubDay(view, 10, press("ArrowDown"))]).toEqual([
      11, 9,
    ]);
  });

  it("jumps a week on page up and page down", () => {
    expect([scrubDay(view, 10, press("PageUp")), scrubDay(view, 10, press("PageDown"))]).toEqual([
      17, 3,
    ]);
  });

  it("jumps to the month's first and last day on home and end", () => {
    expect([scrubDay(view, 10, press("Home")), scrubDay(view, 10, press("End"))]).toEqual([1, 30]);
  });

  it("stops at the month's edges", () => {
    expect([scrubDay(view, 30, press("ArrowLeft")), scrubDay(view, 2, press("PageDown"))]).toEqual([
      30, 1,
    ]);
  });

  it("ignores other keys", () => {
    expect(scrubDay(view, 10, press("Enter"))).toBeNull();
  });

  it("leaves modified keys to the browser", () => {
    expect([
      scrubDay(view, 10, press("ArrowLeft", { altKey: true })),
      scrubDay(view, 10, press("Home", { ctrlKey: true })),
      scrubDay(view, 10, press("ArrowRight", { shiftKey: true })),
      scrubDay(view, 10, press("End", { metaKey: true })),
    ]).toEqual([null, null, null, null]);
  });
});

describe("forecastGeometry", () => {
  const view = forecastView(active(), NOV)!;
  const g = forecastGeometry(view, { width: 290, height: 120, top: 10, bottom: 4 });

  it("puts day 1 at the right edge and the month's last day at the left", () => {
    expect([g.x(1), g.x(30)]).toEqual([290, 0]);
  });

  it("rests zero spend on the plot's floor", () => {
    expect(g.y(0)).toBe(116);
  });

  it("keeps the target and the highest point inside the plot", () => {
    expect(g.y(TARGET)).toBeGreaterThanOrEqual(10);
    expect(g.y(TARGET)).toBeLessThan(116);
  });

  it("makes room for a projection that lands over the target", () => {
    const over = forecastGeometry(forecastView(active({ target: 3000 }), NOV)!, {
      width: 290,
      height: 120,
      top: 10,
      bottom: 4,
    });
    expect(over.y(4070)).toBeGreaterThanOrEqual(10);
    expect(over.y(3000)).toBeGreaterThan(over.y(4070));
  });

  it("draws the actual line from day 1 to today", () => {
    expect(g.actualPath).toBe("M290,112.1 L280,107.3 L270,102.5 L260,98.7");
  });

  it("starts the projected path where the actual line ends", () => {
    expect(g.projectedPath.startsWith("M260,98.7 L250,")).toBe(true);
  });

  it("draws day 1's lone point as a dot rather than an empty path", () => {
    const day1 = forecastView(
      active({
        daysLeft: 30,
        dataDay: 1,
        projection: {
          total: 3100,
          actual: [200],
          projected: Array.from({ length: 30 }, (_, i) => 200 + i * 100),
        },
      }),
      NOV,
    )!;
    const g1 = forecastGeometry(day1, { width: 290, height: 120, top: 10, bottom: 4 });
    expect(g1.actualPath).toBe("M290,112.1 L290,112.1");
  });
});

describe("dayAtOffset", () => {
  const view = forecastView(active(), NOV)!;

  it("reads the right edge as day 1 and the left edge as the last day", () => {
    expect([dayAtOffset(view, 0, 290), dayAtOffset(view, 290, 290)]).toEqual([1, 30]);
  });

  it("snaps to the nearest day", () => {
    expect(dayAtOffset(view, 104, 290)).toBe(11);
  });

  it("clamps a pointer dragged past either edge", () => {
    expect([dayAtOffset(view, -40, 290), dayAtOffset(view, 400, 290)]).toEqual([1, 30]);
  });

  it("reads today on a plot that has no width yet", () => {
    expect(dayAtOffset(view, 0, 0)).toBe(4);
  });
});

describe("axisTicks", () => {
  const on = (today: number, days = 30) => {
    const actual = Array.from({ length: today }, (_, i) => 100 * (i + 1));
    const projected = Array.from({ length: days + 1 - today }, (_, i) => 100 * (today + i));
    return axisTicks(
      forecastView(
        active({
          daysLeft: days - today + 1,
          dataDay: today,
          projection: { total: projected[projected.length - 1], actual, projected },
        }),
        NOV,
      )!,
    );
  };
  const ends = (days = 30) => [
    { at: 1, label: 1, align: "right" },
    { at: days, label: days, align: "left" },
  ];
  const weeks = [
    { at: 8, label: 8, align: "center" },
    { at: 15, label: 15, align: "center" },
    { at: 22, label: 22, align: "center" },
  ];

  it("labels both ends, the week marks and today mid-month", () => {
    expect(on(12)).toEqual([...ends(), ...weeks, { at: 12, label: "today", align: "center" }]);
  });

  it("drops a week mark that would crowd today", () => {
    expect(on(14).map((t) => t.label)).toEqual([1, 30, 8, 22, "today"]);
  });

  it("names day 1 today when the month has just begun", () => {
    expect(on(1)).toEqual([{ at: 1, label: "today", align: "right" }, ends()[1], ...weeks]);
  });

  it("aligns today near day 1 inward from its own day, keeping the end label when there is room", () => {
    expect(on(3)).toEqual([...ends(), ...weeks, { at: 3, label: "today", align: "right" }]);
  });

  it("gives up day 1's label to today on day 2, where both don't fit", () => {
    expect(on(2)).toEqual([ends()[1], ...weeks, { at: 2, label: "today", align: "right" }]);
  });

  it("aligns today near the last day inward from its own day", () => {
    expect(on(28)).toEqual([...ends(), ...weeks, { at: 28, label: "today", align: "left" }]);
  });

  it("gives up the last day's label to today on the day before it", () => {
    expect(on(29)).toEqual([ends()[0], ...weeks, { at: 29, label: "today", align: "left" }]);
  });

  it("names the last day today on the month's last day", () => {
    expect(on(30)).toEqual([ends()[0], { at: 30, label: "today", align: "left" }, ...weeks]);
  });

  it("follows a 28-day month's length", () => {
    expect(on(26, 28)).toEqual([...ends(28), ...weeks, { at: 26, label: "today", align: "left" }]);
  });

  it("follows a 31-day month's length", () => {
    expect(on(12, 31)).toEqual([
      ...ends(31),
      ...weeks,
      { at: 12, label: "today", align: "center" },
    ]);
  });
});

describe("targetDistance", () => {
  const distance = (over: Partial<ActiveOutlook>) =>
    targetDistance(forecastView(active(over), NOV)!);

  it("tells how far under the target the month lands", () => {
    expect(distance({})).toEqual({ side: "under", amount: 930, words: "מתחת ליעד" });
  });

  it("tells how far over the target a crossing month lands", () => {
    expect(distance({ target: 3750, crossingDate: "2026-11-27" })).toEqual({
      side: "over",
      amount: 320,
      words: "מעל היעד",
    });
  });

  it("tells how far over the target a month already over lands", () => {
    expect(distance({ target: 1500, remaining: -100, overBy: 100 })).toEqual({
      side: "over",
      amount: 2570,
      words: "מעל היעד",
    });
  });

  it("says the month lands on the target when the gap rounds to no whole shekel", () => {
    expect(distance({ target: 4070.4 })).toEqual({ side: "on", amount: 0, words: "בדיוק ביעד" });
  });

  it("calls any overshoot over, as the crossing does", () => {
    expect(distance({ target: 4069.8, crossingDate: "2026-11-30" })).toMatchObject({
      side: "over",
      words: "מעל היעד",
    });
  });

  it("shows a sub-shekel overshoot as at least ₪1 over, never ₪0", () => {
    expect(distance({ target: 4069.8, crossingDate: "2026-11-30" }).amount).toBe(1);
  });

  it("keeps the gap in agorot, free of float noise", () => {
    expect(
      distance({ projection: { ...active().projection!, total: 4070.1 }, target: TARGET }).amount,
    ).toBe(929.9);
  });
});

describe("forecastWording's stays-under sentence", () => {
  const sentence = (over: Partial<ActiveOutlook>) =>
    forecastWording(forecastView(active(over), NOV)!).staysUnder;

  it("says this month's pace stays under the target", () => {
    expect(sentence({})).toBe("בקצב הזה תישאר מתחת ליעד");
  });

  it("says the usual month stays under the target when history is the basis", () => {
    expect(sentence({ projectionBasis: "usual-month" })).toBe(
      "לפי החודש הרגיל שלך, תישאר מתחת ליעד",
    );
  });

  it("has nothing to say when the projection crosses the target", () => {
    expect(sentence({ target: 3750, crossingDate: "2026-11-27" })).toBeNull();
  });

  it("has nothing to say when the month is already over, though the outlook names no crossing", () => {
    expect(sentence({ target: 1500, remaining: -100, overBy: 100 })).toBeNull();
  });
});

// Synced on the 10th, today is the 16th: days 11–16 have no data yet.
const stale = () =>
  forecastView(
    active({
      daysLeft: 15,
      dataDay: 10,
      projection: {
        total: 6200,
        actual: Array.from({ length: 10 }, (_, i) => 200 * (i + 1)),
        projected: Array.from({ length: 21 }, (_, i) => 2000 + i * 200),
      },
    }),
    NOV,
  )!;

// Synced before the month began, today is the 3rd: no day has data. The usual
// month lands exactly on the target, so there is no crossing.
const unsynced = () =>
  forecastView(
    active({
      daysLeft: 28,
      dataDay: null,
      projectionBasis: "usual-month",
      projection: {
        total: TARGET,
        actual: [],
        projected: [
          ...Array.from({ length: 20 }, (_, i) => 200 * (i + 1)),
          ...Array.from({ length: 10 }, (_, i) => 4100 + 100 * i),
        ],
      },
    }),
    NOV,
  )!;

describe("forecast series after a stale sync", () => {
  it("keeps today on today and ends the data on the data day", () => {
    expect(stale()).toMatchObject({ today: 16, dataDay: 10, daysInMonth: 30 });
  });

  it("reads the data day from the actual series", () => {
    expect(forecastPoint(stale(), 10)).toEqual({ day: 10, amount: 2000, kind: "actual" });
  });

  it("reads an unsynced day up to today as projected", () => {
    expect([forecastPoint(stale(), 11), forecastPoint(stale(), 16)]).toEqual([
      { day: 11, amount: 2200, kind: "projected" },
      { day: 16, amount: 3200, kind: "projected" },
    ]);
  });

  it("ends the actual line on the data day and starts the projected path there", () => {
    const g = forecastGeometry(stale(), { width: 290, height: 120, top: 10, bottom: 4 });
    const actualEnd = g.actualPath.split(" ").at(-1)!.slice(1);
    expect(actualEnd.startsWith(`${g.x(10)},`)).toBe(true);
    expect(g.projectedPath.startsWith(`M${actualEnd} `)).toBe(true);
  });

  it("marks today, not the data day, on the axis", () => {
    expect(axisTicks(stale()).find((t) => t.label === "today")?.at).toBe(16);
  });

  it("reads today on a plot that has no width yet", () => {
    expect(dayAtOffset(stale(), 0, 0)).toBe(16);
  });
});

describe("forecast series with no data for the month", () => {
  it("keeps today on today with no data day", () => {
    expect(unsynced()).toMatchObject({ today: 3, dataDay: null, daysInMonth: 30 });
  });

  it("reads every day, day 1 included, as projected", () => {
    expect([forecastPoint(unsynced(), 1), forecastPoint(unsynced(), 3)]).toEqual([
      { day: 1, amount: 200, kind: "projected" },
      { day: 3, amount: 600, kind: "projected" },
    ]);
  });

  it("draws no actual line and starts the projected path on day 1", () => {
    const g = forecastGeometry(unsynced(), { width: 290, height: 120, top: 10, bottom: 4 });
    expect(g.actualPath).toBe("");
    expect(g.projectedPath.startsWith(`M${g.x(1)},`)).toBe(true);
  });
});

describe("forecastWording", () => {
  it("names a pace projection a forecast", () => {
    expect(forecastWording(forecastView(active(), NOV)!)).toEqual({
      mark: "צפי",
      basisPhrase: "בקצב הזה",
      end: "צפי לסוף החודש",
      crossing: null,
      staysUnder: "בקצב הזה תישאר מתחת ליעד",
    });
  });

  it("names a history projection the usual month", () => {
    expect(forecastWording(unsynced())).toEqual({
      mark: "החודש הרגיל שלך",
      basisPhrase: "לפי החודש הרגיל שלך",
      end: "סוף החודש, לפי החודש הרגיל שלך",
      crossing: null,
      staysUnder: "לפי החודש הרגיל שלך, תישאר מתחת ליעד",
    });
  });

  it("dates a crossing still ahead", () => {
    const view = forecastView(active({ crossingDate: "2026-11-23" }), NOV)!;
    expect(forecastWording(view).crossing).toBe("בקצב הזה היעד ייחצה ב־23 בנובמבר");
  });

  it("dates a crossing ahead on the usual month's basis", () => {
    const view = forecastView(
      active({ crossingDate: "2026-11-23", projectionBasis: "usual-month" }),
      NOV,
    )!;
    expect(forecastWording(view).crossing).toBe("לפי החודש הרגיל שלך, היעד ייחצה ב־23 בנובמבר");
  });

  it("words a crossing on an unsynced day before today as possibly already passed, undated", () => {
    const view = { ...stale(), crossingDay: 13, atRisk: true };
    expect(forecastWording(view).crossing).toBe("בקצב הזה ייתכן שהיעד כבר נחצה מאז הסנכרון האחרון");
  });

  it("words a crossing today as possibly already passed", () => {
    const view = { ...unsynced(), crossingDay: 3, atRisk: true };
    expect(forecastWording(view).crossing).toBe(
      "לפי החודש הרגיל שלך, ייתכן שהיעד כבר נחצה מאז הסנכרון האחרון",
    );
  });
});

describe("pointKind", () => {
  it("announces a day with data as actual", () => {
    expect(pointKind(stale(), forecastPoint(stale(), 10))).toBe("בפועל");
  });

  it("announces an unsynced day by the projection's name", () => {
    expect(pointKind(stale(), forecastPoint(stale(), 12))).toBe("צפי");
    expect(pointKind(unsynced(), forecastPoint(unsynced(), 2))).toBe("החודש הרגיל שלך");
  });
});

describe("forecast words beside the hero on a stale data day (#373)", () => {
  // Synced on the 15th and the 17th, today the 17th: 1,500 on the 4th, a fresher
  // bank's 6,000 on the 16th, and 3,000 of rent due on the 25th. Invented.
  const JUNE = { year: 2026, month: 6 };
  const outlookAt = (target: number): ActiveOutlook => {
    const row = (id: string, date: string, chargedAmount: number) => ({
      id,
      date,
      description: "חנות לדוגמה",
      chargedAmount,
      categoryId: "shopping",
      categoryType: "expense" as const,
      reconciliationRole: null,
    });
    const outlook = monthOutlook(
      outlookInput({
        month: JUNE,
        today: "2026-06-17",
        now: new Date("2026-06-17T09:00:00Z"),
        target,
        rows: [row("a", "2026-06-04", -1500), row("b", "2026-06-16", -6000)],
        recurring: [
          {
            id: "series-rent",
            name: "Invented Bill",
            amount: 3000,
            expectedDate: "2026-06-25",
            arrived: false,
            awaitingCategory: false,
            cadence: "monthly",
          },
        ],
        history: [3, 4, 5].map((month) => ({ month: { year: 2026, month }, expenses: 4200 })),
        historyCompleteSince: "2025-06-01",
        lastSuccessfulSyncAt: new Date("2026-06-15T06:00:00Z"),
        freshestSuccessfulSyncAt: new Date("2026-06-17T06:00:00Z"),
        credentialCount: 2,
        sync: { running: false, banksDone: 0 },
      }),
    );
    return JSON.parse(JSON.stringify(outlook)) as ActiveOutlook;
  };

  it("lands the month under the target as the hero leaves room under it", () => {
    const outlook = outlookAt(12000);
    const view = forecastView(outlook, JUNE)!;
    expect(outlook.remaining).toBe(1500);
    expect(targetDistance(view)).toEqual({ side: "under", amount: 1500, words: "מתחת ליעד" });
    expect(forecastWording(view).staysUnder).toBe("בקצב הזה תישאר מתחת ליעד");
  });

  it("lands the month over the target when the hero is already over it", () => {
    const outlook = outlookAt(10000);
    const view = forecastView(outlook, JUNE)!;
    expect(outlook.overBy).toBe(500);
    expect(targetDistance(view)).toMatchObject({ side: "over", amount: 500 });
    expect(forecastWording(view).staysUnder).toBeNull();
  });
});

describe("thinHistoryNeed", () => {
  it("asks for one full month in words", () => {
    expect(thinHistoryNeed(1)).toBe("חודש מלא אחד");
  });

  it("counts several full months", () => {
    expect(thinHistoryNeed(3)).toBe("3 חודשים מלאים");
  });
});
