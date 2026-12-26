/**
 * The month's stored rows as the month outlook reads them, and which of them
 * count: shared by the outlook's spend and the "due this month" rule's
 * arrivals, so the two never disagree about a row.
 */
import {
  excludeSettlementLumps,
  monthDateRange,
  type AnalyticsTransaction,
  type ReconciliationRole,
} from "@/lib/analytics";
import type { YearMonth } from "./pace";

export type OutlookRow = {
  id: string;
  /** YYYY-MM-DD, `transactions.date`. */
  date: string;
  description: string;
  chargedAmount: number;
  /** Pairs a `reversed posting` with its credit. */
  categoryId: string | null;
  categoryType: AnalyticsTransaction["categoryType"];
  reconciliationRole: ReconciliationRole | null;
};

/**
 * The month's rows that count, through `throughDate` inclusive: inside the
 * month, not future-dated, and not the flagged settlement lump.
 */
export function countedRows(
  rows: readonly OutlookRow[],
  month: YearMonth,
  throughDate: string,
): OutlookRow[] {
  const { from, to } = monthDateRange(month.year, month.month);
  return excludeSettlementLumps(rows).filter(
    (r) => r.date >= from && r.date <= to && r.date <= throughDate,
  );
}

/** Whether a row adds to spend: expense-typed and not the flagged lump. */
export function countsAsSpend(row: {
  categoryType?: string | null;
  reconciliationRole?: ReconciliationRole | null;
}): boolean {
  return row.categoryType === "expense" && excludeSettlementLumps([row]).length === 1;
}

/** Ids of the month's rows that add to spend. A recurring series has arrived only through one. */
export function spendRowIds(rows: readonly OutlookRow[]): Set<string> {
  return new Set(rows.filter(countsAsSpend).map((r) => r.id));
}
