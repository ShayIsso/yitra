import { israelDayAtUtcMidnight } from "@/lib/calendar";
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
 * of `now`. The subscriptions page renders from it and the attention anomaly
 * count folds it, so the two read one day and one set of detector calls and
 * can never disagree (#376).
 */
export function assessSeries(
  patterns: PersistedRecurringPattern[],
  recentTxns: DetectionTransaction[],
  now: Date,
): SeriesAssessment {
  const today = israelDayAtUtcMidnight(now);
  return {
    today,
    projections: projectSeries(patterns, recentTxns, today),
    alerts: {
      priceChanges: detectPriceChanges(patterns, recentTxns, today),
      missedPayments: detectMissedPayments(patterns, recentTxns, today),
      dormant: detectDormant(patterns, recentTxns, today),
      newlyDetected: detectNewlyDetected(patterns, recentTxns),
    },
  };
}
