/**
 * CONTEXT.md "reversed posting": an expense charge the bank took back. Spend
 * already nets the pair to zero; this answers the other question, "did this
 * charge happen?", for every reader that treats a row as an arrival (the month
 * outlook's recurring arrivals, the biggest-expense insight). Pure and
 * dependency-free like `month-window`, so client-safe code can import it from
 * this file without pulling the analytics index (and the DB client) along.
 */
import { toAgorot } from "./agorot";
import type { AnalyticsTransaction } from "./index";

/** A reversing credit is dated on its debit's day or up to this many days after it. */
export const REVERSAL_WINDOW_DAYS = 7;

export type ReversalRow = {
  id: string;
  /** YYYY-MM-DD. */
  date: string;
  chargedAmount: number;
  categoryId: string | null;
  categoryType: AnalyticsTransaction["categoryType"];
};

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** Whole days from `from` to `to`, both YYYY-MM-DD (parsed as UTC dates, so no DST drift). */
function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(to) - Date.parse(from)) / MS_PER_DAY);
}

const isCategorizedExpense = (r: ReversalRow) =>
  r.categoryType === "expense" && r.categoryId !== null;

/**
 * Ids of the debits among `rows` that are reversed postings: an expense debit
 * with an expense credit of the same absolute amount, in the same category,
 * dated the same day or up to {@link REVERSAL_WINDOW_DAYS} after it. Credits
 * are paired in date order and each cancels at most one debit, the nearest
 * earlier unclaimed one (on a tie, the first in `rows`). The credits themselves
 * are never in the set: they are inflows, never read as an arrival.
 */
export function reversedPostingIds(rows: readonly ReversalRow[]): Set<string> {
  const expense = rows.filter(isCategorizedExpense);
  const debits = expense.filter((r) => r.chargedAmount < 0);
  const credits = expense
    .filter((r) => r.chargedAmount > 0)
    .sort((a, b) => a.date.localeCompare(b.date));

  const reversed = new Set<string>();
  for (const credit of credits) {
    const amount = toAgorot(credit.chargedAmount);
    let nearest: ReversalRow | null = null;
    for (const debit of debits) {
      if (reversed.has(debit.id) || debit.categoryId !== credit.categoryId) continue;
      if (toAgorot(-debit.chargedAmount) !== amount) continue;
      const gap = daysBetween(debit.date, credit.date);
      if (gap < 0 || gap > REVERSAL_WINDOW_DAYS) continue;
      if (!nearest || debit.date > nearest.date) nearest = debit;
    }
    if (nearest) reversed.add(nearest.id);
  }
  return reversed;
}
