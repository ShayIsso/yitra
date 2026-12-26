import { describe, it, expect } from "vitest";
import { syncDayOf, type SyncDay } from "@/lib/calendar";
import { recurringDueThisMonth, type RecurringGroup } from "@/lib/budgets";
import { assessSeries } from "@/lib/recurring-detection";
import {
  awaitingCategory,
  debit,
  decemberNeverSynced,
  decemberOneBankBehind,
  decemberSynced,
  decemberSyncedAfterMidnight,
  decemberUnsynced,
  evidenceOf,
  firstOfLongMonth,
  inputOf,
  lastDayOfMonth,
  late,
  listedAhead,
  listedAfterMonthEnd,
  listedAheadOnDecember14,
  longCadences,
  nextCycle,
  refundAcrossMonthBoundary,
  refundBesideSeriesCharge,
  reversedAcrossMonths,
  reversedPosting,
  series,
  smallRowBesideReversal,
  unevenAmounts,
  type RecurringWorld,
} from "./recurring-world";

const ruleOf = (world: RecurringWorld) => recurringDueThisMonth(inputOf(world));

const listed = (group: RecurringGroup) =>
  group.charges.map((c) => ({
    id: c.id,
    date: c.date,
    late: c.late,
    awaitingCategory: c.awaitingCategory,
  }));

describe("recurringDueThisMonth", () => {
  it("dates a charge the bank already lists for a later day this month to that day", () => {
    const { due, later } = ruleOf(listedAhead);
    expect(listed(due)).toEqual([
      { id: "series-Invented Gym", date: "2026-06-20", late: false, awaitingCategory: false },
    ]);
    expect(due.total).toBe(150);
    expect(later.charges).toEqual([]);
  });

  it("keeps a posting that arrived uncategorized due, awaiting a category and never late", () => {
    const { due, later } = ruleOf(awaitingCategory);
    expect(listed(due)).toEqual([
      { id: "series-Invented Gym", date: "2026-06-02", late: false, awaitingCategory: true },
    ]);
    expect(later.charges).toEqual([]);
  });

  it("lists an arrived series' next cycle only under later, in no this-month figure", () => {
    const { due, later } = ruleOf(nextCycle);
    expect(listed(due)).toEqual([
      { id: "series-Invented Phone", date: "2026-06-25", late: false, awaitingCategory: false },
    ]);
    expect(due.total).toBe(90);
    expect(later).toEqual({
      charges: [
        {
          id: "series-Invented Stream",
          merchant: "invented stream",
          displayName: null,
          cadence: "monthly",
          amount: 40,
          date: "2026-07-03",
          late: false,
          awaitingCategory: false,
        },
      ],
      total: 40,
    });
  });

  it("names each charge as the user named its series, else by its merchant", () => {
    const [phone, stream] = nextCycle.patterns;
    const world = { ...nextCycle, patterns: [{ ...phone, displayName: "My line" }, stream] };
    const names = (w: RecurringWorld) => ruleOf(w).charges.map((c) => c.name);
    expect(names(world)).toEqual(["My line", stream.merchant]);
  });

  it("makes a bill last charged on Jan 31 due at the end of February", () => {
    expect(listed(ruleOf(lastDayOfMonth).due)).toEqual([
      {
        id: "series-Invented Insurance",
        date: "2026-02-28",
        late: false,
        awaitingCategory: false,
      },
    ]);
  });

  it("does not list a bill charged on the 1st of a 31-day month again in that month", () => {
    const { due, later } = ruleOf(firstOfLongMonth);
    expect(due.charges).toEqual([]);
    expect(later.charges.map((c) => [c.id, c.date])).toEqual([
      ["series-Invented Club", "2026-02-01"],
    ]);
  });

  it("marks a charge late once its calendar due date is before today", () => {
    expect(listed(ruleOf(late).due)).toEqual([
      { id: "series-Invented Stream", date: "2026-06-10", late: true, awaitingCategory: false },
    ]);
  });

  it("counts a charge due today as due, not late", () => {
    expect(listed(ruleOf({ ...late, today: "2026-06-10" }).due)).toEqual([
      { id: "series-Invented Stream", date: "2026-06-10", late: false, awaitingCategory: false },
    ]);
  });

  it("dates quarterly and annual series by calendar months, the day clamped to the month", () => {
    const { due, later } = ruleOf(longCadences);
    expect(listed(due)).toEqual([
      { id: "series-Invented License", date: "2026-06-05", late: true, awaitingCategory: false },
      { id: "series-Invented Water", date: "2026-06-30", late: false, awaitingCategory: false },
    ]);
    expect(due.total).toBe(620);
    // The annual domain renews on Aug 1, beyond the 31-day horizon.
    expect(later.charges.map((c) => [c.id, c.date])).toEqual([
      ["series-Invented Tax", "2026-07-10"],
    ]);
  });

  it("keeps an annual bill charged on Feb 29 in February the next year", () => {
    const world: RecurringWorld = {
      month: { year: 2029, month: 2 },
      today: "2029-02-10",
      now: new Date("2029-02-10T09:00:00Z"),
      patterns: [series("Invented License", "annual")],
      rows: [
        debit("Invented License", "2027-02-28", 500),
        debit("Invented License", "2028-02-29", 500),
      ],
    };
    expect(listed(ruleOf(world).due)).toEqual([
      { id: "series-Invented License", date: "2029-02-28", late: false, awaitingCategory: false },
    ]);
  });

  it("keeps an annual bill in its own month across a leap year", () => {
    // Mar 1 2027 + 365 days is Feb 29 2028, but the bill belongs to March.
    const world: RecurringWorld = {
      month: { year: 2028, month: 2 },
      today: "2028-02-10",
      now: new Date("2028-02-10T09:00:00Z"),
      patterns: [series("Invented License", "annual")],
      rows: [
        debit("Invented License", "2026-03-01", 900),
        debit("Invented License", "2027-03-01", 900),
      ],
    };
    const { due, later } = ruleOf(world);
    expect(due.charges).toEqual([]);
    expect(later.charges.map((c) => [c.id, c.date])).toEqual([
      ["series-Invented License", "2028-03-01"],
    ]);
  });

  describe("a charge the bank lists ahead is the next payment (#416)", () => {
    it("dates a later charge the bank already lists after the month's end to that day, not its projection", () => {
      const { due, later } = ruleOf(listedAfterMonthEnd);
      expect(due.charges).toEqual([]);
      expect(later.charges.map((c) => [c.id, c.date])).toEqual([
        ["series-Invented Gym", "2027-01-06"],
      ]);
    });

    it("leaves a series out of later when the charge the bank lists after the month is beyond the horizon", () => {
      // Arrived 1 December; the card lists January's for the 2nd, 32 days out.
      const world: RecurringWorld = {
        month: { year: 2026, month: 12 },
        today: "2026-12-01",
        now: new Date("2026-12-01T09:00:00Z"),
        patterns: [series("Invented Gym")],
        rows: [
          debit("Invented Gym", "2026-10-01", 64),
          debit("Invented Gym", "2026-11-01", 64),
          debit("Invented Gym", "2026-12-01", 64),
          debit("Invented Gym", "2027-01-02", 64),
        ],
      };
      const { due, later } = ruleOf(world);
      expect(due.charges).toEqual([]);
      expect(later.charges).toEqual([]);
    });

    it("lists a charge listed ahead within the month once, under due, and its next cycle nowhere", () => {
      const { due, later } = ruleOf(listedAheadOnDecember14);
      expect(listed(due)).toEqual([
        { id: "series-Invented Gym", date: "2026-12-22", late: false, awaitingCategory: false },
      ]);
      expect(later.charges).toEqual([]);
    });
  });

  it("never dates a later charge inside the month, whatever the day-interval projection says", () => {
    // Oct 1 + 91 days is Dec 31, but the quarterly bill belongs to January.
    const world: RecurringWorld = {
      month: { year: 2025, month: 12 },
      today: "2025-12-10",
      now: new Date("2025-12-10T09:00:00Z"),
      patterns: [series("Invented Water", "quarterly")],
      rows: [
        debit("Invented Water", "2025-04-01", 120),
        debit("Invented Water", "2025-07-01", 120),
        debit("Invented Water", "2025-10-01", 120),
      ],
    };
    const { due, later } = ruleOf(world);
    expect(due.charges).toEqual([]);
    expect(later.charges.map((c) => [c.id, c.date])).toEqual([
      ["series-Invented Water", "2026-01-01"],
    ]);
  });

  it("keeps a series whose only posting this month was reversed due on that posting's day, and late", () => {
    const { due, later } = ruleOf(reversedPosting);
    expect(listed(due)).toEqual([
      { id: "series-Invented Rent", date: "2026-06-10", late: true, awaitingCategory: false },
    ]);
    expect(later.charges).toEqual([]);
  });

  it("arrives through a real posting after a reversal", () => {
    const world = {
      ...reversedPosting,
      today: "2026-06-16",
      rows: [...reversedPosting.rows, debit("Invented Rent", "2026-06-15", 4000)],
    };
    const { due, later } = ruleOf(world);
    expect(due.charges).toEqual([]);
    expect(later.charges.map((c) => [c.id, c.date])).toEqual([
      ["series-Invented Rent", "2026-07-15"],
    ]);
  });

  describe("which postings are the series' charge (#381)", () => {
    it("keeps a series due when its charge was reversed and only a small same-merchant row stands", () => {
      const { due } = ruleOf(smallRowBesideReversal);
      expect(listed(due)).toEqual([
        { id: "series-Invented Rent", date: "2026-06-06", late: true, awaitingCategory: false },
      ]);
      expect(due.total).toBe(4000);
    });

    it("lists no small same-merchant row as a posting", () => {
      const { charges } = ruleOf(smallRowBesideReversal);
      expect(charges.map((c) => c.postingIds)).toEqual([["Invented Rent@2026-06-06"]]);
    });

    it("reads a charge reversed early the next month as never charged, as missed payments do", () => {
      const world = reversedAcrossMonths;
      const { due } = ruleOf(world);
      expect(listed(due)).toEqual([
        { id: "series-Invented Stream", date: "2026-06-28", late: true, awaitingCategory: false },
      ]);

      const { projections, alerts } = assessSeries(
        world.patterns,
        evidenceOf(world.rows),
        world.now,
        syncDayOf(world.now),
      );
      expect(projections[0].evidence?.lastObservedChargeDate.toISOString().slice(0, 10)).toBe(
        "2026-05-28",
      );
      expect(alerts.missedPayments).toMatchObject([
        { patternId: "series-Invented Stream", daysOverdue: 11 },
      ]);
    });

    it("lists a past month's charge reversed after the month's end as due, not arrived, as the missed-payment view does", () => {
      const world: RecurringWorld = { ...reversedAcrossMonths, month: { year: 2026, month: 6 } };
      const { due } = ruleOf(world);
      expect(listed(due)).toEqual([
        { id: "series-Invented Stream", date: "2026-06-28", late: true, awaitingCategory: false },
      ]);
    });

    it("pairs a credit after the month's end with the nearest debit over all the evidence, as the missed-payment view does", () => {
      const world: RecurringWorld = {
        ...reversedAcrossMonths,
        month: { year: 2026, month: 6 },
        rows: [
          ...reversedAcrossMonths.rows,
          { ...debit("Invented Stream", "2026-07-01", 40), id: "Invented Stream early July" },
        ],
      };
      const { charges, due } = ruleOf(world);
      expect(charges.map((c) => c.arrived)).toEqual([true]);
      expect(due.charges).toEqual([]);
    });

    describe("another merchant's refund takes back its own purchase, not the series' charge (#412)", () => {
      it.each([
        ["beside the charge in the month", refundBesideSeriesCharge, "2026-06-06"],
        ["of a purchase in the month before", refundAcrossMonthBoundary, "2026-12-02"],
      ])("reads the charge as arrived when the refund is %s, as detection does", (_, world, on) => {
        const { charges, due } = ruleOf(world);
        expect(charges.map((c) => [c.expectedDate, c.arrived])).toEqual([[on, true]]);
        expect(due.charges).toEqual([]);

        const { projections } = assessSeries(
          world.patterns,
          evidenceOf(world.rows),
          world.now,
          syncDayOf(world.now),
        );
        expect(projections[0].evidence?.lastObservedChargeDate.toISOString().slice(0, 10)).toBe(on);
      });
    });

    describe("a flagged settlement lump pairs in the verdict only when dated after the month (#412)", () => {
      const shared = { categoryId: "cat-shared" };
      const juneWith = (lumpOn: string): RecurringWorld => ({
        month: { year: 2026, month: 6 },
        today: "2026-07-08",
        now: new Date("2026-07-08T09:00:00Z"),
        patterns: [series("Invented Stream")],
        rows: [
          debit("Invented Stream", "2026-04-28", 40, shared),
          debit("Invented Stream", "2026-05-28", 40, shared),
          debit("Invented Stream", "2026-06-28", 40, shared),
          debit("Invented Card Bill", lumpOn, 40, {
            ...shared,
            reconciliationRole: "settlement_lump",
          }),
          { ...debit("Invented Bank Reversal", "2026-07-04", -40, shared), id: "bank reversal" },
        ],
      });

      it("lets the credit take back a lump dated after the month, the charge standing", () => {
        const { charges, due } = ruleOf(juneWith("2026-07-01"));
        expect(charges.map((c) => [c.expectedDate, c.arrived])).toEqual([["2026-06-28", true]]);
        expect(due.charges).toEqual([]);
      });

      it("leaves a lump inside the month out, so the credit takes back the charge", () => {
        const { due } = ruleOf(juneWith("2026-06-30"));
        expect(due.charges.map((c) => c.date)).toEqual(["2026-06-28"]);
      });
    });

    describe("a past month reads every reversal over all the evidence (#413)", () => {
      const viewedInJune = (...rows: RecurringWorld["rows"]): RecurringWorld => ({
        month: { year: 2026, month: 6 },
        today: "2026-07-08",
        now: new Date("2026-07-08T09:00:00Z"),
        patterns: [series("Invented Stream")],
        rows,
      });
      const credit = (amount: number) => ({
        ...debit("Invented Stream", "2026-07-02", -amount),
        id: "Invented Stream reversal",
      });
      const allEvidence = (world: RecurringWorld) =>
        assessSeries(world.patterns, evidenceOf(world.rows), world.now, syncDayOf(world.now))
          .projections[0];

      it("keeps a reversed posting out of the amount and the last charge", () => {
        const world = viewedInJune(
          debit("Invented Stream", "2026-04-28", 40),
          debit("Invented Stream", "2026-05-28", 40),
          debit("Invented Stream", "2026-06-28", 100),
          credit(100),
        );
        const expected = allEvidence(world).evidence!;
        expect(expected.observedAmount).toBe(40);
        expect(expected.lastObservedChargeDate.toISOString().slice(0, 10)).toBe("2026-05-28");
        const { due } = ruleOf(world);
        expect(due.charges.map((c) => c.amount)).toEqual([expected.observedAmount]);
      });

      it("leaves a series dormant when the reversed posting was its only recent charge", () => {
        const world = viewedInJune(
          debit("Invented Stream", "2026-04-09", 40),
          debit("Invented Stream", "2026-05-09", 40),
          debit("Invented Stream", "2026-06-28", 40),
          credit(40),
        );
        expect(allEvidence(world).isLive).toBe(false);
        const { charges, due, later } = ruleOf(world);
        expect(charges).toEqual([]);
        expect(due.charges).toEqual([]);
        expect(later.charges).toEqual([]);
      });

      it("dates the next charge from the last unreversed posting", () => {
        const world = viewedInJune(
          debit("Invented Stream", "2026-04-05", 40),
          debit("Invented Stream", "2026-05-05", 40),
          debit("Invented Stream", "2026-06-05", 40),
          debit("Invented Stream", "2026-06-28", 40),
          credit(40),
        );
        const expected = allEvidence(world).evidence!;
        const { later } = ruleOf(world);
        expect(later.charges.map((c) => c.date)).toEqual([
          expected.projectedDate.toISOString().slice(0, 10),
        ]);
      });
    });

    const juneOn14 = (patterns: RecurringWorld["patterns"], rows: RecurringWorld["rows"]) =>
      ({
        month: { year: 2026, month: 6 },
        today: "2026-06-14",
        now: new Date("2026-06-14T09:00:00Z"),
        patterns,
        rows,
      }) satisfies RecurringWorld;
    const reversedPair = (description: string, date: string, amount: number, on: string) => [
      debit(description, date, amount),
      { ...debit(description, on, -amount), id: `${description}@${date} reversal` },
    ];
    const lastChargeOf = (world: RecurringWorld) =>
      assessSeries(world.patterns, evidenceOf(world.rows), world.now, syncDayOf(world.now))
        .projections[0].evidence?.lastObservedChargeDate.toISOString()
        .slice(0, 10);

    it("keeps postings reversed this month out of the reference, so a small row after them is no arrival", () => {
      const world = juneOn14(
        [series("Invented Rent")],
        [
          debit("Invented Rent", "2026-03-06", 4000),
          debit("Invented Rent", "2026-04-06", 4000),
          debit("Invented Rent", "2026-05-06", 4000),
          ...reversedPair("Invented Rent", "2026-06-01", 1500, "2026-06-02"),
          ...reversedPair("Invented Rent", "2026-06-04", 1500, "2026-06-05"),
          debit("Invented Rent", "2026-06-09", 700),
        ],
      );
      const { due, charges } = ruleOf(world);
      expect(listed(due)).toEqual([
        { id: "series-Invented Rent", date: "2026-06-06", late: true, awaitingCategory: false },
      ]);
      expect(due.total).toBe(4000);
      expect(charges.map((c) => c.postingIds)).toEqual([[]]);
      expect(lastChargeOf(world)).toBe("2026-05-06");
    });

    it("keeps an annual series due when this year's charge was reversed and a smaller row followed", () => {
      const world = juneOn14(
        [series("Invented Insurance", "annual")],
        [
          debit("Invented Insurance", "2025-06-06", 4000),
          ...reversedPair("Invented Insurance", "2026-06-04", 1800, "2026-06-05"),
          debit("Invented Insurance", "2026-06-08", 1200),
        ],
      );
      const { due, charges } = ruleOf(world);
      expect(listed(due)).toEqual([
        {
          id: "series-Invented Insurance",
          date: "2026-06-04",
          late: true,
          awaitingCategory: false,
        },
      ]);
      expect(due.total).toBe(4000);
      expect(charges.map((c) => c.postingIds)).toEqual([["Invented Insurance@2026-06-04"]]);
      expect(lastChargeOf(world)).toBe("2025-06-06");
    });

    it("keeps postings reversed before the month out of the due rule's reference", () => {
      const world = juneOn14(
        [series("Invented Rent")],
        [
          debit("Invented Rent", "2026-03-06", 4000),
          debit("Invented Rent", "2026-04-06", 4000),
          ...reversedPair("Invented Rent", "2026-05-01", 1500, "2026-05-02"),
          ...reversedPair("Invented Rent", "2026-05-04", 1500, "2026-05-05"),
          debit("Invented Rent", "2026-05-06", 4000),
          debit("Invented Rent", "2026-06-08", 700),
        ],
      );
      const { due, charges } = ruleOf(world);
      expect(listed(due)).toEqual([
        { id: "series-Invented Rent", date: "2026-06-06", late: true, awaitingCategory: false },
      ]);
      expect(charges.map((c) => c.postingIds)).toEqual([[]]);
    });
  });

  it("rounds each expected amount to the agora and totals the rounded amounts", () => {
    const { due, charges } = ruleOf(unevenAmounts);
    expect(due.charges.map((c) => c.amount)).toEqual([33.33, 33.33, 33.33]);
    expect(charges.map((c) => c.amount)).toEqual([33.33, 33.33, 33.33]);
    expect(due.total).toBe(99.99);
  });

  it("leaves out paused and dead series", () => {
    const world: RecurringWorld = {
      ...late,
      patterns: [
        series("Invented Stream", "monthly", { status: "paused" }),
        series("Invented Club"),
      ],
      rows: [...late.rows, debit("Invented Club", "2026-03-01", 90)],
    };
    const { charges, due, later } = ruleOf(world);
    expect([charges, due.charges, later.charges]).toEqual([[], [], []]);
  });

  describe("a charge on its month's last day stays due on the last day (#383)", () => {
    /** The due group for one live series charged on `chargeDates`, viewed in `month` on `today`. */
    const dueIn = (
      cadence: "monthly" | "quarterly" | "annual",
      chargeDates: string[],
      month: { year: number; month: number },
      today = `${month.year}-${String(month.month).padStart(2, "0")}-01`,
    ) => {
      const world: RecurringWorld = {
        month,
        today,
        now: new Date(`${today}T09:00:00Z`),
        patterns: [series("Invented Bill", cadence)],
        rows: chargeDates.map((date) => debit("Invented Bill", date, 100)),
      };
      return listed(ruleOf(world).due);
    };
    const dueOn = (date: string) => [
      { id: "series-Invented Bill", date, late: false, awaitingCategory: false },
    ];

    it("moves a last charge on Feb 28 of a non-leap year to Mar 31", () => {
      expect(
        dueIn("monthly", ["2026-12-28", "2027-01-28", "2027-02-28"], { year: 2027, month: 3 }),
      ).toEqual(dueOn("2027-03-31"));
    });

    it("reads only the last charge: Dec 30, Jan 30, Feb 28 is still due Mar 31", () => {
      expect(
        dueIn("monthly", ["2025-12-30", "2026-01-30", "2026-02-28"], { year: 2026, month: 3 }),
      ).toEqual(dueOn("2026-03-31"));
    });

    it("moves a last charge on Apr 30 to May 31", () => {
      expect(
        dueIn("monthly", ["2026-02-28", "2026-03-31", "2026-04-30"], { year: 2026, month: 5 }),
      ).toEqual(dueOn("2026-05-31"));
    });

    it("keeps the plain clamp for a day that isn't its month's last: Jan 30 to Feb 28", () => {
      expect(
        dueIn("monthly", ["2025-11-30", "2025-12-30", "2026-01-30"], { year: 2026, month: 2 }),
      ).toEqual(dueOn("2026-02-28"));
    });

    it("keeps the plain day for a day that isn't its month's last: Mar 30 to Apr 30, May 30 to Jun 30", () => {
      expect(
        dueIn("monthly", ["2026-01-30", "2026-02-28", "2026-03-30"], { year: 2026, month: 4 }),
      ).toEqual(dueOn("2026-04-30"));
      expect(
        dueIn("monthly", ["2026-03-30", "2026-04-29", "2026-05-30"], { year: 2026, month: 6 }),
      ).toEqual(dueOn("2026-06-30"));
    });

    it("in a leap year, moves Feb 28 to Mar 28 and Feb 29 to Mar 31", () => {
      expect(
        dueIn("monthly", ["2027-12-28", "2028-01-28", "2028-02-28"], { year: 2028, month: 3 }),
      ).toEqual(dueOn("2028-03-28"));
      expect(
        dueIn("monthly", ["2027-12-31", "2028-01-31", "2028-02-29"], { year: 2028, month: 3 }),
      ).toEqual(dueOn("2028-03-31"));
    });

    it("moves a quarterly month-end charge to the target month's last day", () => {
      expect(
        dueIn("quarterly", ["2026-05-31", "2026-08-31", "2026-11-30"], {
          year: 2027,
          month: 2,
        }),
      ).toEqual(dueOn("2027-02-28"));
      expect(
        dueIn("quarterly", ["2027-05-31", "2027-08-31", "2027-11-30"], {
          year: 2028,
          month: 2,
        }),
      ).toEqual(dueOn("2028-02-29"));
      expect(
        dueIn("quarterly", ["2025-10-31", "2026-01-31", "2026-04-30"], {
          year: 2026,
          month: 7,
        }),
      ).toEqual(dueOn("2026-07-31"));
    });

    it("moves an annual month-end charge to the target month's last day", () => {
      expect(
        dueIn("annual", ["2026-02-28", "2027-02-28", "2028-02-29"], { year: 2029, month: 2 }),
      ).toEqual(dueOn("2029-02-28"));
      expect(
        dueIn("annual", ["2025-02-28", "2026-02-28", "2027-02-28"], { year: 2028, month: 2 }),
      ).toEqual(dueOn("2028-02-29"));
    });

    it("is not late before the month's end when the last charge was a clamped Feb 28", () => {
      expect(
        dueIn(
          "monthly",
          ["2025-12-31", "2026-01-31", "2026-02-28"],
          { year: 2026, month: 3 },
          "2026-03-30",
        ),
      ).toEqual(dueOn("2026-03-31"));
    });
  });

  describe("late only once the data covers the due date (#400)", () => {
    const lateIds = (world: RecurringWorld, syncDay?: SyncDay | null) => {
      const input = inputOf(world);
      const { due } = recurringDueThisMonth(syncDay === undefined ? input : { ...input, syncDay });
      return due.charges.filter((c) => c.late).map((c) => c.id);
    };

    it("marks none late on Dec 5 when the oldest sync was Nov 28, and keeps all four due at the same subtotal", () => {
      const unsynced = ruleOf(decemberUnsynced);
      const synced = ruleOf(decemberSynced);
      expect(unsynced.due.charges.map((c) => [c.id, c.date, c.late])).toEqual([
        ["series-Invented Rent", "2026-12-01", false],
        ["series-Invented Phone", "2026-12-02", false],
        ["series-Invented Gym", "2026-12-04", false],
        ["series-Invented Stream", "2026-12-04", false],
      ]);
      expect(unsynced.due.total).toBe(3310);
      expect(unsynced.charges).toEqual(synced.charges);
      expect(unsynced.later).toEqual(synced.later);
      expect({ ...unsynced.due, charges: unsynced.due.charges.map((c) => c.id) }).toEqual({
        ...synced.due,
        charges: synced.due.charges.map((c) => c.id),
      });
    });

    it("marks the ones due before Dec 5 late after a sync on Dec 5 that didn't find them", () => {
      expect(lateIds(decemberSynced)).toEqual([
        "series-Invented Rent",
        "series-Invented Phone",
        "series-Invented Gym",
        "series-Invented Stream",
      ]);
    });

    it("with the oldest sync on Dec 6 and today Dec 8, marks Dec 5 late and neither Dec 6 nor Dec 7", () => {
      expect(lateIds(decemberSyncedAfterMidnight, { israelDay: "2026-12-06" })).toEqual([
        "series-Invented Water",
      ]);
      expect(ruleOf(decemberSyncedAfterMidnight).due.charges.map((c) => c.date)).toEqual([
        "2026-12-05",
        "2026-12-06",
        "2026-12-07",
      ]);
    });

    it("marks nothing late when the oldest sync predates the due dates, though one bank synced today", () => {
      expect(lateIds(decemberOneBankBehind)).toEqual([]);
    });

    it("marks nothing late with no successful sync", () => {
      expect(lateIds(decemberNeverSynced)).toEqual([]);
      expect(lateIds(decemberSynced, null)).toEqual([]);
    });

    it("still needs the due date before today when the sync day is later", () => {
      expect(
        lateIds(
          { ...decemberUnsynced, today: "2026-12-04" },
          { israelDay: decemberUnsynced.today },
        ),
      ).toEqual(["series-Invented Rent", "series-Invented Phone"]);
    });
  });

  it("judges silence on the given day: the death threshold is crossed at day 45", () => {
    // Last charged Apr 17: 44 days of silence on May 31, 45 on June 1.
    const world = (today: string, month: { year: number; month: number }): RecurringWorld => ({
      month,
      today,
      now: new Date(`${today}T09:00:00Z`),
      patterns: [series("Invented Stream")],
      rows: [
        debit("Invented Stream", "2026-03-17", 40),
        debit("Invented Stream", "2026-04-17", 40),
      ],
    });
    expect(ruleOf(world("2026-05-31", { year: 2026, month: 5 })).due.charges).toHaveLength(1);
    expect(ruleOf(world("2026-06-01", { year: 2026, month: 6 })).charges).toEqual([]);
  });
});
