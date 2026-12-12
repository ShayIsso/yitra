import { describe, it, expect } from "vitest";
import { countedThroughToday, monthToDateWindow } from "../month-to-date";

const MARCH = { year: 2026, month: 3 };
const at = (date: string) => ({ date });
/** The window as of a sync on `today`: the comparison main made before the data day (#415). */
const syncedToday = <R extends { date: string }>(
  month: { year: number; month: number },
  today: string,
  rows: { month: R[]; previous: R[] },
) => monthToDateWindow(month, today, rows, { israelDay: today });

describe("countedThroughToday", () => {
  const rows = [at("2026-03-02"), at("2026-03-15"), at("2026-03-28")];

  it("counts a running month's rows through today: a row dated ahead is not spent yet", () => {
    expect(countedThroughToday(MARCH, "2026-03-15", rows)).toEqual(rows.slice(0, 2));
  });

  it("counts a closed month whole", () => {
    expect(countedThroughToday(MARCH, "2026-04-01", rows)).toEqual(rows);
  });

  it("counts nothing for a month that has not started", () => {
    expect(countedThroughToday(MARCH, "2026-02-27", rows)).toEqual([]);
  });
});

describe("monthToDateWindow", () => {
  const month = [at("2026-03-03"), at("2026-03-20")];
  const previous = [at("2026-02-03"), at("2026-02-12"), at("2026-02-27")];

  it("cuts a running month and the month before at the same day", () => {
    const today = "2026-03-12";
    expect(syncedToday(MARCH, today, { month, previous })).toEqual({
      basis: "month-to-date",
      through: today,
      month: [month[0]],
      previous: previous.slice(0, 2),
    });
  });

  it("compares a closed month whole with the whole month before", () => {
    expect(syncedToday(MARCH, "2026-05-01", { month, previous })).toEqual({
      basis: "whole-month",
      through: "2026-03-31",
      month,
      previous,
    });
  });

  it("has no window for a month that has not started", () => {
    expect(monthToDateWindow(MARCH, "2026-02-27", { month, previous }, null)).toBeNull();
  });
});

describe("monthToDateWindow through the data day", () => {
  const DECEMBER = { year: 2026, month: 12 };
  const TODAY = "2026-12-14";
  const month = [at("2026-12-02"), at("2026-12-04"), at("2026-12-08"), at("2026-12-22")];
  const previous = [at("2026-11-02"), at("2026-11-04"), at("2026-11-09"), at("2026-11-14")];

  it("cuts both months at the data day when the last sync is before today", () => {
    expect(
      monthToDateWindow(DECEMBER, TODAY, { month, previous }, { israelDay: "2026-12-04" }),
    ).toEqual({
      basis: "month-to-date",
      through: "2026-12-04",
      comparedThrough: 4,
      month: month.slice(0, 2),
      previous: previous.slice(0, 2),
    });
  });

  it("leaves a row after the data day out of the comparison, though it is on or before today", () => {
    const window = monthToDateWindow(
      DECEMBER,
      TODAY,
      { month, previous },
      { israelDay: "2026-12-04" },
    );
    expect(window?.month).not.toContainEqual(at("2026-12-08"));
  });

  it("compares through today, saying no day, when the sync is today", () => {
    expect(monthToDateWindow(DECEMBER, TODAY, { month, previous }, { israelDay: TODAY })).toEqual({
      basis: "month-to-date",
      through: TODAY,
      month: month.slice(0, 3),
      previous: previous.slice(0, 4),
    });
  });

  it("names the month before's last day when the data day is past its end", () => {
    const window = monthToDateWindow(
      { year: 2027, month: 3 },
      "2027-03-31",
      { month: [], previous: [at("2027-02-28")] },
      { israelDay: "2027-03-30" },
    );
    expect(window).toEqual({
      basis: "month-to-date",
      through: "2027-03-30",
      comparedThrough: 28,
      month: [],
      previous: [at("2027-02-28")],
    });
  });

  it("compares a month with no data day yet through today, as before", () => {
    const expected = {
      basis: "month-to-date",
      through: TODAY,
      month: month.slice(0, 3),
      previous,
    };
    expect(
      monthToDateWindow(DECEMBER, TODAY, { month, previous }, { israelDay: "2026-11-28" }),
    ).toEqual(expected);
    expect(monthToDateWindow(DECEMBER, TODAY, { month, previous }, null)).toEqual(expected);
  });

  it("compares a closed month whole whatever the sync", () => {
    expect(
      monthToDateWindow(DECEMBER, "2027-01-14", { month, previous }, { israelDay: "2026-12-04" }),
    ).toEqual({ basis: "whole-month", through: "2026-12-31", month, previous });
  });
});

describe("countedThroughToday, whatever the sync", () => {
  it("still counts a running month's rows through today, a row after the data day included", () => {
    const rows = [at("2026-12-02"), at("2026-12-08"), at("2026-12-22")];
    expect(countedThroughToday({ year: 2026, month: 12 }, "2026-12-14", rows)).toEqual(
      rows.slice(0, 2),
    );
  });
});
