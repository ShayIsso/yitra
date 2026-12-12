// Public interface for the recurring-detection module.
// Consumers import exclusively from here — never from internal files.

export { detectPatterns } from "./detect";
export { computeNextExpectedDate } from "./next-date";
export { persistDetectedPatterns, runDetection, countPendingAnomalies } from "./scan";
export { drizzleRecurringStore } from "./store";
export { evidenceAsOf, evidenceSince } from "./evidence-window";
export type { RecurringStore } from "./store";
export type {
  RecurringPattern,
  DetectionTransaction,
  Cadence,
  PersistedRecurringPattern,
  PriceChangeAlert,
  MissedPaymentAlert,
  NewlyDetectedAlert,
  DormantAlert,
} from "./types";
export {
  detectPriceChanges,
  detectMissedPayments,
  detectNewlyDetected,
  detectDormant,
  countAnomalyAlerts,
} from "./anomalies";
export type { AnomalyAlertLists } from "./anomalies";
export { assessSeries } from "./assess";
export type { SeriesAssessment } from "./assess";
export {
  projectSeries,
  projectSeriesFrom,
  projectUpcomingCharges,
  DEFAULT_HORIZON_DAYS,
  indexChargesByMerchant,
  reversalCreditsAsOf,
  reversedAsOf,
  seriesCharges,
  seriesEvidence,
} from "./project";
export type {
  ChargeEvidence,
  SeriesProjection,
  ProjectedCharge,
  UpcomingChargesForecast,
} from "./project";
