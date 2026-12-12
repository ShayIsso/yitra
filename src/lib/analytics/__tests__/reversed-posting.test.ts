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
    description: "דירה לדוגמה",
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

describe("reversedPostingIds prefers the credit's own merchant", () => {
  const series = (date: string) => row(date, -40, { description: "מנוי לדוגמה" });
  const shop = (date: string, chargedAmount: number) =>
    row(date, chargedAmount, { description: "חנות לדוגמה" });

  it("reverses the credit's own merchant's purchase, not a nearer series charge", () => {
    const purchase = shop("2026-06-05", -40);
    expect(reversed([purchase, series("2026-06-06"), shop("2026-06-08", 40)])).toEqual([
      purchase.id,
    ]);
  });

  it("still reverses the nearest debit when no debit in the window is the credit's merchant", () => {
    const earlier = series("2026-06-05");
    const nearer = series("2026-06-06");
    const bankWorded = row("2026-06-08", 40, { description: "ביטול עסקה" });
    expect(reversed([earlier, nearer, bankWorded])).toEqual([nearer.id]);
  });

  it("ignores a same-merchant debit outside the window", () => {
    const nearest = series("2026-06-14");
    expect(reversed([shop("2026-06-05", -40), nearest, shop("2026-06-16", 40)])).toEqual([
      nearest.id,
    ]);
  });

  it("ignores a same-merchant debit of another amount or category", () => {
    const nearest = series("2026-06-07");
    expect(
      reversed([
        shop("2026-06-05", -45),
        row("2026-06-05", -40, { description: "חנות לדוגמה", categoryId: "home" }),
        nearest,
        shop("2026-06-08", 40),
      ]),
    ).toEqual([nearest.id]);
  });

  it("reads the merchant through merchant identity, so a drifted descriptor is the same merchant", () => {
    const purchase = row("2026-06-05", -40, { description: "WWW.SHOP-EXAMPLE.COM 4821" });
    expect(
      reversed([
        purchase,
        series("2026-06-06"),
        row("2026-06-08", 40, { description: "shop-example.com" }),
      ]),
    ).toEqual([purchase.id]);
  });

  it("takes the nearest of the credit's own merchant's debits, equally near by row id", () => {
    const far = shop("2026-06-02", -40);
    const a = shop("2026-06-05", -40);
    const b = shop("2026-06-05", -40);
    const [lower] = [a, b].sort((x, y) => (x.id < y.id ? -1 : 1));
    expect(reversed([b, far, a, series("2026-06-06"), shop("2026-06-08", 40)])).toEqual([lower.id]);
  });

  it("lets a later credit of the merchant fall back once its merchant's debit is taken", () => {
    const purchase = shop("2026-06-05", -40);
    const charge = series("2026-06-06");
    expect(reversed([purchase, charge, shop("2026-06-07", 40), shop("2026-06-08", 40)])).toEqual(
      [purchase.id, charge.id].sort(),
    );
  });

  it("reads credits in date order, so an earlier credit's fallback can take a debit first", () => {
    const purchase = shop("2026-06-05", -40);
    const bankWorded = row("2026-06-06", 40, { description: "ביטול עסקה" });
    const later = shop("2026-06-07", 40);
    expect(reversalCredits([later, purchase, bankWorded])).toEqual(
      new Map([[purchase.id, bankWorded.id]]),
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
