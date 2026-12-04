/**
 * The one owner of CONTEXT.md "reversed posting", read by every reader that
 * treats a row as "this charge happened". Pure and dependency-free like
 * `month-window` — it must import nothing from the analytics index, not even
 * types — so client-safe code can import this file without pulling the DB
 * client into the bundle.
 */
import { toAgorot } from "./agorot";
import { monthDateRange } from "./month-window";

/** A reversing credit is dated on its debit's day or up to this many days after it. */
export const REVERSAL_WINDOW_DAYS = 7;

export type ReversalRow = {
  id: string;
  /** YYYY-MM-DD. */
  date: string;
  chargedAmount: number;
  categoryId: string | null;
  categoryType: string | null;
};

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** Whole days from `from` to `to`, both YYYY-MM-DD (parsed as UTC dates, so no DST drift). */
function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(to) - Date.parse(from)) / MS_PER_DAY);
}

const shiftDays = (isoDate: string, days: number): string =>
  new Date(Date.parse(isoDate) + days * MS_PER_DAY).toISOString().slice(0, 10);

type DateRange = { from: string; to: string };

/**
 * The days on either side of a month whose rows can take part in reversing
 * one of its postings: a debit late in the month is reversed early in the
 * next, and a credit early in the month may reverse one from the month before.
 * Inclusive YYYY-MM-DD bounds, strictly outside the month.
 */
export function reversalMargins(month: { year: number; month: number }): {
  before: DateRange;
  after: DateRange;
} {
  const { from, to } = monthDateRange(month.year, month.month);
  return {
    before: { from: shiftDays(from, -REVERSAL_WINDOW_DAYS), to: shiftDays(from, -1) },
    after: { from: shiftDays(to, 1), to: shiftDays(to, REVERSAL_WINDOW_DAYS) },
  };
}

const isCategorizedExpense = (r: ReversalRow) =>
  r.categoryType === "expense" && r.categoryId !== null;

/** Date, then id: the month reads carry no ORDER BY, so input order is not stable. */
export const byDateThenId = (a: { id: string; date: string }, b: { id: string; date: string }) =>
  a.date.localeCompare(b.date) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * Ids of the debits among `rows` that are reversed postings. Of two equally
 * near debits a credit cancels the one with the lower id. Amounts compare to
 * the agora. The credits themselves are never in the set.
 */
export function reversedPostingIds(rows: readonly ReversalRow[]): Set<string> {
  return new Set(reversalCredits(rows).keys());
}

/** Each reversed posting's id, mapped to the id of the credit that reversed it. */
export function reversalCredits(rows: readonly ReversalRow[]): Map<string, string> {
  const expense = rows.filter(isCategorizedExpense);
  const debits = expense.filter((r) => r.chargedAmount < 0);
  const credits = expense.filter((r) => r.chargedAmount > 0).sort(byDateThenId);

  const reversed = new Map<string, string>();
  for (const credit of credits) {
    const amount = toAgorot(credit.chargedAmount);
    let nearest: ReversalRow | null = null;
    for (const debit of debits) {
      if (reversed.has(debit.id) || debit.categoryId !== credit.categoryId) continue;
      if (toAgorot(-debit.chargedAmount) !== amount) continue;
      const gap = daysBetween(debit.date, credit.date);
      if (gap < 0 || gap > REVERSAL_WINDOW_DAYS) continue;
      const nearer =
        !nearest ||
        debit.date > nearest.date ||
        (debit.date === nearest.date && debit.id < nearest.id);
      if (nearer) nearest = debit;
    }
    if (nearest) reversed.set(nearest.id, credit.id);
  }
  return reversed;
}
