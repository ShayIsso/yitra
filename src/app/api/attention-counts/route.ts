import { NextResponse } from "next/server";
import { getUncategorizedTransactionCount } from "@/lib/transactions";
import { createReviewStore } from "@/lib/ai-categorization";
import { countPendingAnomalies, drizzleRecurringStore } from "@/lib/recurring-detection";
import { getOldestSuccessfulSyncDay, getRecurringDueThisMonth } from "@/lib/budgets";
import { getPendingGroupCount } from "@/lib/reconciliation/inbox-store";

// Independent scalars for the dashboard's attention feeder (#196): the widget
// that renders them fetches this route rather than re-fetching full row lists
// or opening each source page. No input, so no Zod boundary.
//
// `lateRecurring` is judged on the current Israel month whatever month home
// shows, by the shared "due this month" rule (#353): it is the number of late
// charges `/api/recurring-upcoming` lists. A series that is also a missed-payment
// alert counts in `anomalies` too: each count equals what its own link opens (#374).
export async function GET() {
  // One clock read and one sync-day read, so the two recurring counts never
  // straddle Israel midnight or a sync finishing.
  const now = new Date();
  const syncDay = await getOldestSuccessfulSyncDay();
  const [uncategorized, needsReview, anomalies, reviewQueue, dueThisMonth] = await Promise.all([
    getUncategorizedTransactionCount(),
    createReviewStore().getPendingSuggestionCount(),
    countPendingAnomalies(drizzleRecurringStore, now, syncDay),
    getPendingGroupCount(),
    getRecurringDueThisMonth(now, syncDay),
  ]);
  const lateRecurring = dueThisMonth.due.charges.filter((charge) => charge.late).length;

  return NextResponse.json({ uncategorized, needsReview, anomalies, reviewQueue, lateRecurring });
}
