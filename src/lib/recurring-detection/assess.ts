import { israelDayAtUtcMidnight, type SyncDay } from "@/lib/calendar";
import {
  detectDormant,
  detectMissedPayments,
  detectNewlyDetected,
  detectPriceChanges,
} from "./anomalies";
import { projectSeries, type SeriesProjection } from "./project";
import type { DetectionTransaction, PersistedRecurringPattern } from "./types";

export type SeriesAssessment = {
  /** The `home calendar day` of `now` at UTC midnight: the day everything here was judged on. */
  today: Date;
  /** How far the data reaches: silence was measured up to it, never past today. */
  syncDay: SyncDay | null;
  /** One per pattern, in input order. */
  projections: SeriesProjection[];
  alerts: {
    priceChanges: ReturnType<typeof detectPriceChanges>;
    missedPayments: ReturnType<typeof detectMissedPayments>;
    dormant: ReturnType<typeof detectDormant>;
    newlyDetected: ReturnType<typeof detectNewlyDetected>;
  };
};

/**
 * Every series' projection and every anomaly alert, judged on the Israel day
 * of `now` with silence measured up to `syncDay`. The subscriptions page
 * renders from it and the attention anomaly count folds it, so the two read
 * the same two days and one set of detector calls and can never disagree
 * (#376, #401).
 */
export function assessSeries(
  patterns: PersistedRecurringPattern[],
  recentTxns: DetectionTransaction[],
  now: Date,
  syncDay: SyncDay | null,
): SeriesAssessment {
  const today = israelDayAtUtcMidnight(now);
  return {
    today,
    syncDay,
    projections: projectSeries(patterns, recentTxns, today, syncDay),
    alerts: {
      priceChanges: detectPriceChanges(patterns, recentTxns, today),
      missedPayments: detectMissedPayments(patterns, recentTxns, today, syncDay),
      dormant: detectDormant(patterns, recentTxns, today, syncDay),
      newlyDetected: detectNewlyDetected(patterns, recentTxns),
    },
  };
}
