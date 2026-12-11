/**
 * Whole-month arithmetic for savings goals and the per-month entry sugar
 * (CONTEXT.md "savings goal"). Month counts are inclusive — see progress.ts.
 * Kept free of the analytics import so the client-side form schema can derive
 * the cumulative target a per-month entry would store (#402).
 */

/** A calendar month. Day is deliberately absent — goals reason in whole months. */
export type YearMonth = { year: number; month: number };

/** "YYYY-MM", the storage format of a goal's months. */
export const YEAR_MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

/** Parses "YYYY-MM" (the storage format) into a {@link YearMonth}. */
export function parseYearMonth(value: string): YearMonth {
  if (!YEAR_MONTH_PATTERN.test(value)) {
    throw new RangeError(`Invalid YYYY-MM month: ${value}`);
  }
  const [year, month] = value.split("-").map(Number);
  return { year, month };
}

/** Formats a {@link YearMonth} back into the "YYYY-MM" storage format. */
export function formatYearMonth(ym: YearMonth): string {
  return `${String(ym.year).padStart(4, "0")}-${String(ym.month).padStart(2, "0")}`;
}

/** The month a YYYY-MM-DD calendar day falls in. */
export function monthOfCalendarDay(day: string): YearMonth {
  return parseYearMonth(day.slice(0, 7));
}

/**
 * Signed count of whole months from `a` to `b` (b − a) — a raw difference, so
 * Jan→Dec is 11. The inclusive span used by pacing and per-month sugar adds one
 * to this (see progress.ts's module comment on the inclusive convention).
 */
export function monthsBetween(a: YearMonth, b: YearMonth): number {
  return (b.year - a.year) * 12 + (b.month - a.month);
}

/**
 * Per-month phrasing sugar → cumulative target: "save `monthlyAmount` each month
 * until `targetMonth`" resolves to the same cumulative goal the rest of the
 * module reasons about. Uses the inclusive span so "₪1000 לחודש Jan→Dec" =
 * opening + 12 × 1000 and the derived goal paces at exactly `monthlyAmount`.
 */
export function cumulativeTargetFromMonthly(
  opening: number,
  monthlyAmount: number,
  startMonth: YearMonth,
  targetMonth: YearMonth,
): number {
  const months = Math.max(0, monthsBetween(startMonth, targetMonth) + 1);
  return opening + monthlyAmount * months;
}

/**
 * Inverse of {@link cumulativeTargetFromMonthly}: the per-month rate a cumulative
 * deadline goal implies, over the inclusive span. `null` when there is no span to
 * spread across — no target month, or a target before the start (start == target
 * is a valid one-month span).
 */
export function monthlyAmountFromCumulative(
  opening: number,
  target: number,
  startMonth: YearMonth,
  targetMonth: YearMonth | null,
): number | null {
  if (!targetMonth) return null;
  const diff = monthsBetween(startMonth, targetMonth);
  if (diff < 0) return null;
  return (target - opening) / (diff + 1);
}
