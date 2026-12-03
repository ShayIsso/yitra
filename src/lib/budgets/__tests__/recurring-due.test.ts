import { describe, it, expect } from "vitest";
import { recurringDueThisMonth, type RecurringGroup } from "@/lib/budgets";
import {
  awaitingCategory,
  debit,
  firstOfLongMonth,
  inputOf,
  lastDayOfMonth,
  late,
  listedAhead,
  longCadences,
  nextCycle,
  reversedPosting,
  series,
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
