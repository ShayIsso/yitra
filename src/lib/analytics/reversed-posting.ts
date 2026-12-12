/**
 * The one owner of CONTEXT.md "reversed posting", read by every reader that
 * treats a row as "this charge happened". Pure like `month-window` — it must
 * import nothing from the analytics index, not even types — so client-safe
 * code can import this file without pulling the DB client into the bundle.
 * `transaction-matching` is the one import from outside analytics: it owns
 * `merchant identity` and is itself dependency-free.
 */
import { sameMerchant } from "@/lib/transaction-matching";
import { toAgorot } from "./agorot";
import { monthDateRange } from "./month-window";

/** A reversing credit is dated on its debit's day or up to this many days after it. */
export const REVERSAL_WINDOW_DAYS = 7;

export type ReversalRow = {
  id: string;
  /** YYYY-MM-DD. */
  date: string;
  /** The bank's descriptor, never the user's custom one: it names the `merchant identity`. */
  description: string;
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

/**
 * The days after a month whose rows can reverse one of its postings: a debit
 * late in the month is reversed early in the next. Inclusive YYYY-MM-DD bounds,
 * strictly after the month. Which of the month's postings were reversed needs
 * the days before it too ({@link reversalLeadIn}).
 */
export function reversalMargin(month: { year: number; month: number }): {
  from: string;
  to: string;
} {
  const { to } = monthDateRange(month.year, month.month);
  return { from: shiftDays(to, 1), to: shiftDays(to, REVERSAL_WINDOW_DAYS) };
}

/**
 * The days before a month whose debits a credit early in it can reverse: the
 * last `REVERSAL_WINDOW_DAYS` days of the month before. Inclusive YYYY-MM-DD
 * bounds, strictly before the month.
 *
 * They decide the month's postings as well as its credits: a credit early in
 * the month takes back its own merchant's debit from these days rather than a
 * nearer one in the month (#412). So a reader of a month hands the pairing
 * every earlier row it already holds, these days at the least; only a chain of
 * refunds reaching back past those rows can still set it apart from a reader
 * of all the evidence (CONTEXT.md "reversed posting").
 */
export function reversalLeadIn(month: { year: number; month: number }): {
  from: string;
  to: string;
} {
  const { from } = monthDateRange(month.year, month.month);
  return { from: shiftDays(from, -REVERSAL_WINDOW_DAYS), to: shiftDays(from, -1) };
}

const isCategorizedExpense = (r: ReversalRow) =>
  r.categoryType === "expense" && r.categoryId !== null;

/** Date, then id: the month reads carry no ORDER BY, so input order is not stable. */
export const byDateThenId = (a: { id: string; date: string }, b: { id: string; date: string }) =>
  a.date.localeCompare(b.date) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * Ids of the debits among `rows` that are reversed postings. A credit cancels
 * a debit of its own `merchant identity` when one is in reach, otherwise any
 * (#412): a bank often words its reversal row unlike the charge it takes back,
 * yet another merchant's refund must not take a series' charge when the
 * refunded purchase is right there. Of two equally near debits a credit
 * cancels the one with the lower id. Amounts compare to the agora. The
 * credits themselves are never in the set.
 */
export function reversedPostingIds(rows: readonly ReversalRow[]): Set<string> {
  return new Set(reversalCredits(rows).keys());
}

const nearerThan = (debit: ReversalRow, nearest: ReversalRow | null) =>
  !nearest || debit.date > nearest.date || (debit.date === nearest.date && debit.id < nearest.id);

/** Each reversed posting's id, mapped to the id of the credit that reversed it. */
export function reversalCredits(rows: readonly ReversalRow[]): Map<string, string> {
  const expense = rows.filter(isCategorizedExpense);
  const debits = expense.filter((r) => r.chargedAmount < 0);
  const credits = expense.filter((r) => r.chargedAmount > 0).sort(byDateThenId);

  const reversed = new Map<string, string>();
  for (const credit of credits) {
    const amount = toAgorot(credit.chargedAmount);
    let nearest: ReversalRow | null = null;
    let nearestOwn: ReversalRow | null = null;
    for (const debit of debits) {
      if (reversed.has(debit.id) || debit.categoryId !== credit.categoryId) continue;
      if (toAgorot(-debit.chargedAmount) !== amount) continue;
      const gap = daysBetween(debit.date, credit.date);
      if (gap < 0 || gap > REVERSAL_WINDOW_DAYS) continue;
      if (nearerThan(debit, nearest)) nearest = debit;
      if (nearerThan(debit, nearestOwn) && sameMerchant(debit.description, credit.description)) {
        nearestOwn = debit;
      }
    }
    const paired = nearestOwn ?? nearest;
    if (paired) reversed.set(paired.id, credit.id);
  }
  return reversed;
}
