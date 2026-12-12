/**
 * Which rows of a month count as of today, and the window a month is compared
 * with the month before over. Pure and dependency-free like `insights.ts`; the
 * insights aggregate and the home trends share it, so their month-over-month
 * figures can never disagree on a window.
 */
import { monthDataDay, type SyncDay } from "@/lib/calendar";
import { monthPosition, previousMonth, type InsightMonth } from "./insights";
import { monthDateRange } from "./month-window";

const dayOf = (row: { date: string }) => Number(row.date.slice(8, 10));

const lastDateOf = ({ year, month }: InsightMonth) => monthDateRange(year, month).to;

const daysIn = (month: InsightMonth) => Number(lastDateOf(month).slice(8, 10));

/**
 * Where `month` stands as of `today`, as the predicate a row of it (or of the
 * month before, over the same days) must pass to count; null before it starts.
 * A running month counts through `dataDay` when there is one, else today.
 */
function cutoff(
  month: InsightMonth,
  today: string,
  dataDay: number | null,
): {
  basis: MonthToDateBasis;
  /** The last day of `month` that counts. */
  through: number;
  /** Whether that is the data day, before today. */
  dataDayCut: boolean;
  counts: (row: { date: string }) => boolean;
} | null {
  const position = monthPosition(month, today);
  if (position.phase === "not-started") return null;
  if (position.phase === "closed") {
    return { basis: "whole-month", through: daysIn(month), dataDayCut: false, counts: () => true };
  }
  const through = dataDay ?? position.day;
  return {
    basis: "month-to-date",
    through,
    dataDayCut: through < position.day,
    counts: (row) => dayOf(row) <= through,
  };
}

/**
 * The rows of `month` that count as of `today`: a running month's through
 * today (a row the bank lists ahead, such as an installment, is not spent
 * yet), a closed month's all of them, a month not started none. A row after
 * the data day counts here, as it does in the month outlook's spent.
 */
export function countedThroughToday<R extends { date: string }>(
  month: InsightMonth,
  today: string,
  rows: readonly R[],
): R[] {
  const cut = cutoff(month, today, null);
  return cut ? rows.filter(cut.counts) : [];
}

/** A running month is compared month-to-date, a closed month whole. */
export type MonthToDateBasis = "month-to-date" | "whole-month";

export type MonthToDateWindow<R> = {
  basis: MonthToDateBasis;
  /** YYYY-MM-DD, the last day of the month that is compared. */
  through: string;
  /**
   * When a running month is compared through its data day, before today: the
   * last day of the month before that the comparison counts (the data day,
   * within that month's length), so the caption can name the days. Absent
   * when the comparison runs through today or the month is closed.
   */
  comparedThrough?: number;
  /** The month's rows that are compared. */
  month: R[];
  /** The month before's rows over the same days. */
  previous: R[];
};

/**
 * A month against the month before over the same window (CONTEXT.md
 * "month-to-date comparison"): a running month through its data day against
 * the month before through the same day, since early in a month a whole
 * previous month would dwarf a few days of this one, and days after the data
 * day are unknown, not zero-spend; a closed month whole against the whole
 * month before. Null for a month that has not started. A row after the data
 * day is in neither side, though it counts in the month's figures
 * ({@link countedThroughToday}). A month with no data day yet is compared
 * through today, as before #415, whether nothing of it has synced or it is
 * partly synced (CONTEXT.md names both cases). Rows are only windowed, never filtered otherwise: month totals
 * stay type-driven, and per-category figures drop flagged settlement lumps on
 * their own (`computeCategoryNetSpend`).
 */
export function monthToDateWindow<R extends { date: string }>(
  month: InsightMonth,
  today: string,
  rows: { month: readonly R[]; previous: readonly R[] },
  syncDay: SyncDay | null,
): MonthToDateWindow<R> | null {
  const cut = cutoff(month, today, monthDataDay(month, today, syncDay));
  if (cut === null) return null;
  const window = {
    basis: cut.basis,
    through: `${lastDateOf(month).slice(0, 8)}${String(cut.through).padStart(2, "0")}`,
    month: rows.month.filter(cut.counts),
    previous: rows.previous.filter(cut.counts),
  };
  return cut.dataDayCut
    ? { ...window, comparedThrough: Math.min(cut.through, daysIn(previousMonth(month))) }
    : window;
}
