export const dynamic = "force-dynamic";

import { getOldestSuccessfulSyncDay } from "@/lib/budgets";
import {
  assessSeries,
  drizzleRecurringStore,
  evidenceAsOf,
  paymentCandidates,
  type PaymentCandidate,
} from "@/lib/recurring-detection";
import { getAssignableCategories } from "@/lib/categories";
import type { Category } from "@/lib/categories";
import { SubscriptionsHeader } from "./header";
import { SubscriptionsLoadError } from "./load-error";
import {
  offersPaidAnotherWay,
  toSubscriptionRows,
  type AnomalyAlerts,
  type SubscriptionRow,
} from "./rows";
import { SubscriptionsView } from "./subscriptions-view";

async function loadSubscriptions(): Promise<{
  subscriptions: SubscriptionRow[];
  alerts: AnomalyAlerts;
  /** By series id, for the rows that offer "paid another way" only. */
  candidates: Record<string, PaymentCandidate[]>;
}> {
  // One transaction read feeds every detector and the projection: the same
  // liveness evidence, and the same sync day, the upcoming forecast uses, so
  // the two pages agree.
  const now = new Date();
  const pendingSyncDay = getOldestSuccessfulSyncDay();
  const [patterns, recentTxns, syncDay] = await Promise.all([
    drizzleRecurringStore.getPersistedPatterns(),
    pendingSyncDay.then((day) =>
      drizzleRecurringStore.getTransactionsForDetection(evidenceAsOf(now, day)),
    ),
    pendingSyncDay,
  ]);

  // The attention anomaly count folds this same assessment, so its number is
  // this page's alert list.
  const assessment = assessSeries(patterns, recentTxns, now, syncDay);
  const subscriptions = toSubscriptionRows(patterns, assessment);
  const candidates = Object.fromEntries(
    subscriptions.flatMap((row, i) =>
      offersPaidAnotherWay(row)
        ? [[row.id, paymentCandidates(patterns[i], patterns, recentTxns, now)]]
        : [],
    ),
  );
  return { subscriptions, alerts: assessment.alerts, candidates };
}

export default async function SubscriptionsPage() {
  let data: Awaited<ReturnType<typeof loadSubscriptions>>;
  try {
    data = await loadSubscriptions();
  } catch {
    // Nothing is logged: a driver error can carry query parameters, i.e. bank data.
    return (
      <div className="space-y-6">
        <SubscriptionsHeader />
        <SubscriptionsLoadError />
      </div>
    );
  }

  // For the naming dialog's optional category field: assignable (leaf) only
  // (ADR-0011 §3), a group is never a valid assignment. Optional, so a failed
  // read only hides the field.
  const categories: Category[] = await getAssignableCategories().catch(() => []);

  return (
    <div className="space-y-6">
      <SubscriptionsHeader />
      <SubscriptionsView
        subscriptions={data.subscriptions}
        alerts={data.alerts}
        candidates={data.candidates}
        categories={categories}
      />
    </div>
  );
}
