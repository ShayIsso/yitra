import { NextResponse } from "next/server";
import { ZodError, z } from "zod";
import {
  buildInsightFacts,
  getAccountBalances,
  getMonthTransactionDetails,
  getRollupCategories,
  getTransactionDetailsBetween,
  previousMonth,
  reversalMargin,
  selectInsights,
} from "@/lib/analytics";
import {
  getBudgetStatuses,
  getMonthlyTargets,
  getSuccessfulSyncRange,
  isMonthClosed,
  recurringDueThisMonth,
} from "@/lib/budgets";
import {
  drizzleRecurringStore,
  evidenceAsOf,
  projectUpcomingCharges,
} from "@/lib/recurring-detection";
import { getUncategorizedTransactionCount } from "@/lib/transactions";
import { createReviewStore } from "@/lib/ai-categorization";
import { formatZodError } from "@/lib/api-utils";
import {
  dayAtUtcMidnight,
  isUnsyncedReach,
  israelCalendarDay,
  monthDataReach,
  syncDayOf,
} from "@/lib/calendar";

const querySchema = z.object({
  year: z.coerce.number().int().min(2000).max(2100),
  month: z.coerce.number().int().min(1).max(12),
});

/**
 * The home screen's insights aggregate (#313): one request composing the
 * existing analytics, budgets, recurring and attention reads server-side, so
 * the client never stitches insights together from paged transaction reads.
 * Returns the selected, ordered insight cards and the day they were judged on;
 * the recap card carries its whole fact, so the reduced facts stay server-side.
 */
export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const { year, month } = querySchema.parse(Object.fromEntries(searchParams));
    const now = new Date();
    // The home calendar day, the same "today" the month outlook uses; the
    // budget pace read below takes it explicitly so both agree.
    const today = israelCalendarDay(now);
    const previous = previousMonth({ year, month });
    const beforePrevious = previousMonth(previous);
    const margin = reversalMargin({ year, month });
    const syncRange = getSuccessfulSyncRange();
    const pendingSyncDay = syncRange.then(({ oldest }) => syncDayOf(oldest));

    const [
      monthRows,
      previousRows,
      beforePreviousRows,
      marginRows,
      categories,
      balances,
      budgetStatuses,
      { expenseTarget },
      patterns,
      recentTxns,
      uncategorized,
      needsReview,
      syncDay,
      { oldest, freshest },
    ] = await Promise.all([
      getMonthTransactionDetails(year, month),
      getMonthTransactionDetails(previous.year, previous.month),
      getMonthTransactionDetails(beforePrevious.year, beforePrevious.month),
      // Read apart from the month rows so no total can take them in.
      getTransactionDetailsBetween(margin.from, margin.to),
      getRollupCategories(),
      pendingSyncDay.then((syncDay) => getAccountBalances(syncDay, now)),
      getBudgetStatuses(year, month, today),
      getMonthlyTargets(),
      drizzleRecurringStore.getPersistedPatterns(),
      pendingSyncDay.then((syncDay) =>
        drizzleRecurringStore.getTransactionsForDetection(evidenceAsOf(now, syncDay)),
      ),
      getUncategorizedTransactionCount(),
      createReviewStore().getPendingSuggestionCount(),
      pendingSyncDay,
      syncRange,
    ]);

    // The outlook's own reading of "unsynced" (a closed month and a first-run
    // install, with no sync to read, never are): the spending insights go
    // silent where the hero and the sections already say nothing has synced.
    const unsynced =
      oldest !== null &&
      !isMonthClosed({ year, month }, today) &&
      isUnsyncedReach(monthDataReach({ year, month }, today, oldest, freshest));

    // Liveness on the same two days the month outlook judges it on.
    const { upcoming } = projectUpcomingCharges(
      patterns,
      recentTxns,
      dayAtUtcMidnight(today),
      syncDay,
    );
    // The month outlook's own due set, so the card shows the hero's figure.
    const { due } = recurringDueThisMonth({
      month: { year, month },
      today,
      syncDay,
      patterns,
      transactions: recentTxns,
      rows: monthRows,
    });

    const facts = buildInsightFacts({
      month: { year, month },
      today,
      syncDay,
      unsynced,
      rows: { month: monthRows, previous: previousRows, beforePrevious: beforePreviousRows },
      reversalMarginRows: marginRows,
      reversalEvidence: recentTxns.map((t) => ({
        id: t.id,
        date: t.date,
        description: t.description,
        chargedAmount: t.chargedAmount,
        categoryId: t.categoryId ?? null,
        categoryType: t.categoryType ?? null,
        reconciliationRole: t.reconciliationRole ?? null,
      })),
      categories,
      balances,
      attention: { uncategorized, needsReview },
      budgets: budgetStatuses.map(({ budget, pace }) => ({
        budgetId: budget.id,
        categoryId: budget.categoryId,
        verdict: pace.verdict,
        spent: pace.spent,
        limit: pace.limit,
      })),
      liveRecurring: upcoming.map((charge) => ({
        cadence: charge.cadence,
        amount: charge.expectedAmount,
      })),
      recurringDue: due,
      expenseTarget,
    });

    return NextResponse.json({ today: facts.today, unsynced, insights: selectInsights(facts) });
  } catch (err) {
    if (err instanceof ZodError) {
      return NextResponse.json({ error: formatZodError(err) }, { status: 400 });
    }
    throw err;
  }
}
