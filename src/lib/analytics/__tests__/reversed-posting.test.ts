import { describe, it, expect } from "vitest";
import {
  REVERSAL_WINDOW_DAYS,
  reversalCredits,
  reversalLeadIn,
  reversalMargin,
  reversedPostingIds,
  type ReversalRow,
} from "@/lib/analytics/reversed-posting";

let nextId = 0;
function row(
  date: string,
  chargedAmount: number,
  over: Partial<ReversalRow> = {},
): ReversalRow & { id: string } {
  nextId += 1;
  return {
    id: `row-${nextId}`,
    date,
    chargedAmount,
    categoryId: "rent",
    categoryType: "expense",
    ...over,
  };
}

const reversed = (rows: ReversalRow[]) => [...reversedPostingIds(rows)].sort();

describe("reversedPostingIds", () => {
  it("reverses a debit cancelled by an equal same-category credit the next day", () => {
    const debit = row("2026-06-10", -4000);
    expect(reversed([debit, row("2026-06-11", 4000)])).toEqual([debit.id]);
  });

  it("reverses a debit cancelled the same day", () => {
    const debit = row("2026-06-10", -4000);
    expect(reversed([row("2026-06-10", 4000), debit])).toEqual([debit.id]);
  });

  it("keeps the window at seven days: day 7 reverses, day 8 does not", () => {
    expect(REVERSAL_WINDOW_DAYS).toBe(7);
    const debit = row("2026-06-28", -4000);
    expect(reversed([debit, row("2026-07-05", 4000)])).toEqual([debit.id]);
    expect(reversed([row("2026-06-28", -4000), row("2026-07-06", 4000)])).toEqual([]);
  });

  it("matches amounts to the agora, ignoring float residue", () => {
    const debit = row("2026-06-10", -(10.1 + 20.2));
    expect(reversed([debit, row("2026-06-11", 30.3)])).toEqual([debit.id]);
  });

  describe("is not a reversal", () => {
    it("for a credit of a different amount", () => {
      expect(reversed([row("2026-06-10", -4000), row("2026-06-11", 3999)])).toEqual([]);
    });

    it("for a credit in a different category", () => {
      expect(
        reversed([row("2026-06-10", -4000), row("2026-06-11", 4000, { categoryId: "home" })]),
      ).toEqual([]);
    });

    it("for a credit dated before the debit", () => {
      expect(reversed([row("2026-06-09", 4000), row("2026-06-10", -4000)])).toEqual([]);
    });

    it("for a credit more than seven days after the debit", () => {
      expect(reversed([row("2026-06-10", -4000), row("2026-06-18", 4000)])).toEqual([]);
    });

    it("for rows that are not expense-typed", () => {
      expect(
        reversed([
          row("2026-06-10", -4000, { categoryType: "transfer" }),
          row("2026-06-11", 4000, { categoryType: "transfer" }),
        ]),
      ).toEqual([]);
      expect(
        reversed([row("2026-06-10", -4000), row("2026-06-11", 4000, { categoryType: "income" })]),
      ).toEqual([]);
    });

    it("for uncategorized rows", () => {
      expect(
        reversed([
          row("2026-06-10", -4000, { categoryId: null, categoryType: null }),
          row("2026-06-11", 4000, { categoryId: null, categoryType: null }),
        ]),
      ).toEqual([]);
    });
  });

  it("lets one credit cancel only the nearest earlier of two equal debits", () => {
    const earlier = row("2026-06-08", -4000);
    const nearer = row("2026-06-10", -4000);
    expect(reversed([earlier, nearer, row("2026-06-11", 4000)])).toEqual([nearer.id]);
  });

  it("reverses one of two same-day equal debits for one credit", () => {
    expect(
      reversed([row("2026-06-10", -4000), row("2026-06-10", -4000), row("2026-06-11", 4000)]),
    ).toHaveLength(1);
  });

  it("breaks a tie between equally near debits by row id, whatever the input order", () => {
    const a = row("2026-06-10", -4000, { id: "row-a" });
    const b = row("2026-06-10", -4000, { id: "row-b" });
    const credit = row("2026-06-11", 4000);
    expect(reversed([a, b, credit])).toEqual(["row-a"]);
    expect(reversed([b, a, credit])).toEqual(["row-a"]);
  });

  it("lets two credits cancel two debits, each claiming its nearest unclaimed one", () => {
    const first = row("2026-06-08", -4000);
    const second = row("2026-06-10", -4000);
    expect(reversed([first, second, row("2026-06-11", 4000), row("2026-06-12", 4000)])).toEqual(
      [first.id, second.id].sort(),
    );
  });
});

describe("reversalCredits", () => {
  it("names the credit that reversed each reversed debit", () => {
    // The 11th's credit takes the nearer debit (the 10th); the 12th's the one left.
    const earlier = row("2026-06-09", -4000);
    const nearer = row("2026-06-10", -4000);
    const first = row("2026-06-11", 4000);
    const second = row("2026-06-12", 4000);
    expect(reversalCredits([second, nearer, first, earlier])).toEqual(
      new Map([
        [nearer.id, first.id],
        [earlier.id, second.id],
      ]),
    );
  });

  it("is empty when no credit reverses a debit", () => {
    expect(reversalCredits([row("2026-06-10", -4000), row("2026-06-11", 3999)]).size).toBe(0);
  });
});

describe("reversalMargin", () => {
  it("takes the window's days after a month, none inside it", () => {
    expect(reversalMargin({ year: 2026, month: 3 })).toEqual({
      from: "2026-04-01",
      to: "2026-04-07",
    });
  });

  it("crosses into the next year", () => {
    expect(reversalMargin({ year: 2026, month: 12 })).toEqual({
      from: "2027-01-01",
      to: "2027-01-07",
    });
  });

  it("starts the day after the month's last day, a leap day included", () => {
    expect(reversalMargin({ year: 2026, month: 2 })).toEqual({
      from: "2026-03-01",
      to: "2026-03-07",
    });
    expect(reversalMargin({ year: 2028, month: 2 })).toEqual({
      from: "2028-03-01",
      to: "2028-03-07",
    });
    expect(reversalMargin({ year: 2026, month: 4 })).toEqual({
      from: "2026-05-01",
      to: "2026-05-07",
    });
  });
});

describe("reversalLeadIn", () => {
  it("takes the window's last days of the month before, none inside the month", () => {
    expect(reversalLeadIn({ year: 2026, month: 3 })).toEqual({
      from: "2026-02-22",
      to: "2026-02-28",
    });
  });

  it("reaches back into the year before", () => {
    expect(reversalLeadIn({ year: 2027, month: 1 })).toEqual({
      from: "2026-12-25",
      to: "2026-12-31",
    });
  });

  it("ends on the month before's last day, a leap day included", () => {
    expect(reversalLeadIn({ year: 2028, month: 3 })).toEqual({
      from: "2028-02-23",
      to: "2028-02-29",
    });
    expect(reversalLeadIn({ year: 2026, month: 5 })).toEqual({
      from: "2026-04-24",
      to: "2026-04-30",
    });
  });
});
