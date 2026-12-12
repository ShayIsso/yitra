import { describe, it, expect } from "vitest";
import {
  computeCategoryNetSpend,
  computeTopMerchants,
  topMerchantsThroughToday,
  type MerchantTransaction,
} from "../index";

type Row = MerchantTransaction & { date: string; categoryId: string };

const row = (
  date: string,
  description: string,
  chargedAmount: number,
  categoryId: string,
  reconciliationRole: Row["reconciliationRole"] = null,
): Row => ({
  date,
  description,
  chargedAmount,
  categoryId,
  categoryType: "expense",
  reconciliationRole,
});

const DECEMBER = { year: 2026, month: 12 };
const TODAY = "2026-12-14";

const ROWS: Row[] = [
  row("2026-12-02", "מסעדה לדוגמה", -260, "food"),
  row("2026-12-05", "מזומן לדוגמה", -80, "cash"),
  row("2026-12-22", "חנות לדוגמה", -64, "shop"),
  row("2026-12-14", "חנות ספרים לדוגמה", -300, "books"),
  row("2026-12-06", "חנות ספרים לדוגמה", 400, "books"),
  row("2026-12-04", "פירעון כרטיס לדוגמה", -900, "cards", "settlement_lump"),
];

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

describe("topMerchantsThroughToday", () => {
  it("counts a running month's rows through today, not a row listed ahead", () => {
    const merchants = topMerchantsThroughToday(DECEMBER, TODAY, ROWS);
    expect(merchants.map((m) => m.merchant)).toEqual(["מסעדה לדוגמה", "מזומן לדוגמה"]);
  });

  it("agrees with the categories over the same rows, floors and lump exclusion included", () => {
    const merchants = topMerchantsThroughToday(DECEMBER, TODAY, ROWS);
    const categorySpend = [
      ...computeCategoryNetSpend(ROWS.filter((r) => r.date <= TODAY)).values(),
    ];
    expect(sum(merchants.map((m) => m.amount))).toBe(sum(categorySpend.filter((a) => a > 0)));
    expect(sum(merchants.map((m) => m.amount))).toBe(340);
  });

  it("counts the listed-ahead row once its day is today", () => {
    const merchants = topMerchantsThroughToday(DECEMBER, "2026-12-22", ROWS);
    expect(merchants.map((m) => m.merchant)).toContain("חנות לדוגמה");
  });

  it("keeps a closed month whole", () => {
    expect(topMerchantsThroughToday(DECEMBER, "2027-01-04", ROWS)).toEqual(
      computeTopMerchants(ROWS),
    );
  });

  it("honours the limit", () => {
    expect(topMerchantsThroughToday(DECEMBER, TODAY, ROWS, 1)).toHaveLength(1);
  });
});
