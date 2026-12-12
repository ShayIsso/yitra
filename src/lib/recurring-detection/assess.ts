import { israelDayAtUtcMidnight, type SyncDay } from "@/lib/calendar";
import {
  detectDormant,
  detectMissedPayments,
  detectNewlyDetected,
  detectPriceChanges,
  dormantIn,
  missedPaymentsIn,
  priceChangesIn,
} from "./anomalies";
import { projectSeriesFrom, seriesEvidence, type SeriesProjection } from "./project";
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
 * (#376, #401). The merchant index and the reversal view are built once and
 * every verdict reads them, so the projections and the alerts share them (#414).
 */
export function assessSeries(
  patterns: PersistedRecurringPattern[],
  recentTxns: DetectionTransaction[],
  now: Date,
  syncDay: SyncDay | null,
): SeriesAssessment {
  const today = israelDayAtUtcMidnight(now);
  const evidence = seriesEvidence(recentTxns, today);
  const projections = projectSeriesFrom(patterns, evidence, syncDay);
  return {
    today,
    syncDay,
    projections,
    alerts: {
      priceChanges: priceChangesIn(patterns, evidence),
      missedPayments: missedPaymentsIn(patterns, projections),
      dormant: dormantIn(patterns, projections, syncDay),
      newlyDetected: detectNewlyDetected(patterns, recentTxns),
    },
  };
}
