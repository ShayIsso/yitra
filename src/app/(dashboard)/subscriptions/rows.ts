import type { SyncDay } from "@/lib/calendar";
import type {
  DormantAlert,
  MissedPaymentAlert,
  NewlyDetectedAlert,
  PersistedRecurringPattern,
  PriceChangeAlert,
  SeriesAssessment,
  SeriesProjection,
} from "@/lib/recurring-detection";

/**
 * What the series' charge evidence says right now (ADR-0012, CONTEXT.md
 * "liveness evidence" / "projected charge"). Derived from the projection only:
 * the stored `next_expected_date` is never displayed.
 *
 * - `upcoming`: live, projected charge today or later. A charge the bank
 *   already lists for a day after today is that projected charge, and
 *   `lastChargeDate` names the latest one on or before today: null when every
 *   charge in the data is listed ahead (#416).
 * - `passed`: live, projected charge before the sync day and not in the data
 *   yet: still expected any day. Never "late": that word is the `recurring
 *   due this month` rule's calendar verdict, and near a month's end the
 *   day-interval projection disagrees with it (#401).
 * - `unsynced`: live, projected charge on or after the sync day and before
 *   today: nobody has read whether it came. `syncDay` is null with no
 *   successful sync.
 * - `silent`: dead by evidence (silence past the death threshold): no
 *   projected charge, only how long it has been quiet.
 * - `no-evidence`: no matching charge in the window at all.
 */
export type SubscriptionLiveness =
  | { kind: "upcoming"; projectedDate: string; lastChargeDate: string | null; daysUntil: number }
  | { kind: "passed"; projectedDate: string; lastChargeDate: string }
  | { kind: "unsynced"; projectedDate: string; syncDay: string | null }
  | { kind: "silent"; lastChargeDate: string }
  | { kind: "no-evidence" };

export type SubscriptionRow = {
  id: string;
  merchant: string;
  displayName: string | null;
  expectedAmount: number;
  cadence: "monthly" | "quarterly" | "annual";
  /** The projected next charge (ISO date); null when the series is not live. Sort key. */
  projectedDate: string | null;
  liveness: SubscriptionLiveness;
  status: "active" | "paused" | "canceled";
  confirmedAt: Date | null;
  /** The transaction the user linked as the last charge (CONTEXT.md "paid another way"), else null. */
  paidAnotherWay: {
    transactionId: string;
    description: string;
    date: string;
    amount: number;
  } | null;
};

export type AnomalyAlerts = {
  priceChanges: PriceChangeAlert[];
  missedPayments: MissedPaymentAlert[];
  newlyDetected: NewlyDetectedAlert[];
  dormant: DormantAlert[];
};

const MS_PER_DAY = 86_400_000;

const isoDate = (d: Date) => d.toISOString().slice(0, 10);

/**
 * One table row from a persisted pattern and its projection, on the two days
 * the projection was judged on: `today`, the `home calendar day` at UTC
 * midnight (`israelDayAtUtcMidnight`), counts the days to the next charge;
 * `syncDay` says whether a passed one is in data anyone has read.
 */
export function toSubscriptionRow(
  pattern: PersistedRecurringPattern,
  projection: SeriesProjection,
  today: Date,
  syncDay: SyncDay | null,
): SubscriptionRow {
  const { isLive, evidence } = projection;
  let liveness: SubscriptionLiveness;
  if (!evidence) {
    liveness = { kind: "no-evidence" };
  } else if (!isLive) {
    // A dead series gets no projected charge; projecting one is the #192 defect.
    liveness = { kind: "silent", lastChargeDate: isoDate(evidence.lastObservedChargeDate) };
  } else {
    // Counted from today, never the sync day (#401). The ceiling is the
    // forecast horizon's own (`projectUpcomingCharges`), so the two agree on
    // a `today` that isn't midnight-aligned (0 = due today).
    const daysUntil =
      Math.ceil((evidence.projectedDate.getTime() - today.getTime()) / MS_PER_DAY) || 0;
    const projectedDate = isoDate(evidence.projectedDate);
    if (daysUntil >= 0) {
      const lastChargeDate =
        evidence.lastChargeThroughToday && isoDate(evidence.lastChargeThroughToday);
      liveness = { kind: "upcoming", projectedDate, lastChargeDate, daysUntil };
    } else if (syncDay === null || projectedDate >= syncDay.israelDay) {
      // The same cut #400 makes for "late": a charge due on the sync day may
      // post after the sync ran.
      liveness = { kind: "unsynced", projectedDate, syncDay: syncDay?.israelDay ?? null };
    } else {
      // A projection before today means no series charge is listed ahead
      // (#416), so the latest charge is already on or before today.
      const lastChargeDate = isoDate(evidence.lastObservedChargeDate);
      liveness = { kind: "passed", projectedDate, lastChargeDate };
    }
  }

  const linked = evidence?.paidAnotherWay ?? null;
  return {
    id: pattern.id,
    merchant: pattern.merchant,
    displayName: pattern.displayName,
    expectedAmount: pattern.expectedAmount,
    cadence: pattern.cadence,
    projectedDate: "projectedDate" in liveness ? liveness.projectedDate : null,
    liveness,
    status: pattern.status,
    confirmedAt: pattern.confirmedAt,
    paidAnotherWay: linked && {
      transactionId: linked.id,
      description: linked.customDescription ?? linked.description,
      date: linked.date,
      amount: Math.abs(linked.chargedAmount),
    },
  };
}

/**
 * Whether the row offers "שולם בדרך אחרת": an active series whose charge has
 * passed, or that went quiet. Home's calendar rule can call a charge late a
 * day before this page's day count passes it (28 February days against a
 * 30-day cadence), so a charge due by tomorrow is offered too.
 */
export function offersPaidAnotherWay({ status, liveness }: SubscriptionRow): boolean {
  if (status !== "active") return false;
  return liveness.kind !== "upcoming" || liveness.daysUntil <= 1;
}

/**
 * The page's table rows: each pattern with its projection, on the two days
 * the assessment was judged on, so the page never holds a day of its own to
 * get wrong (#376, #401).
 */
export function toSubscriptionRows(
  patterns: PersistedRecurringPattern[],
  { projections, today, syncDay }: SeriesAssessment,
): SubscriptionRow[] {
  return patterns.map((pattern, i) => toSubscriptionRow(pattern, projections[i], today, syncDay));
}

export type SortKey = "expectedAmount" | "projectedDate";
export type SortDir = "asc" | "desc";

export function sortSubscriptionRows(
  rows: SubscriptionRow[],
  key: SortKey,
  dir: SortDir,
): SubscriptionRow[] {
  return [...rows].sort((a, b) => {
    if (key === "expectedAmount") {
      const cmp = a.expectedAmount - b.expectedAmount;
      return dir === "asc" ? cmp : -cmp;
    }
    // Rows without liveness evidence have no projected charge: they sort last
    // in both directions rather than clustering at whichever end null lands on.
    if (a.projectedDate === null || b.projectedDate === null) {
      if (a.projectedDate === b.projectedDate) return 0;
      return a.projectedDate === null ? 1 : -1;
    }
    const cmp = a.projectedDate.localeCompare(b.projectedDate);
    return dir === "asc" ? cmp : -cmp;
  });
}

export type FilterKey =
  | "all"
  | "price_change"
  | "missed_payment"
  | "newly_detected"
  | "dormant"
  | "active";

const FILTER_ORDER: FilterKey[] = [
  "all",
  "price_change",
  "missed_payment",
  "newly_detected",
  "dormant",
  "active",
];

function alertCount(alerts: AnomalyAlerts, key: FilterKey): number | null {
  switch (key) {
    case "price_change":
      return alerts.priceChanges.length;
    case "missed_payment":
      return alerts.missedPayments.length;
    case "newly_detected":
      return alerts.newlyDetected.length;
    case "dormant":
      return alerts.dormant.length;
    default:
      return null;
  }
}

/** The filters worth offering: none without alerts; otherwise all, active and each alert kind present. */
export function visibleFilters(alerts: AnomalyAlerts): FilterKey[] {
  const total =
    alerts.priceChanges.length +
    alerts.missedPayments.length +
    alerts.newlyDetected.length +
    alerts.dormant.length;
  if (total === 0) return [];
  return FILTER_ORDER.filter((key) => {
    const count = alertCount(alerts, key);
    return count === null || count > 0;
  });
}

export function filterSubscriptionRows(
  rows: SubscriptionRow[],
  alerts: AnomalyAlerts,
  filter: FilterKey,
): SubscriptionRow[] {
  const ids = (list: { patternId: string }[]) => new Set(list.map((a) => a.patternId));
  const dormant = ids(alerts.dormant);
  switch (filter) {
    // Dormant series appear ONLY under the dormant filter: dead by evidence,
    // they await the owner's verdict rather than reading as live subscriptions.
    case "all":
      return rows.filter((r) => !dormant.has(r.id));
    case "active":
      return rows.filter((r) => r.status === "active" && !dormant.has(r.id));
    case "dormant":
      return rows.filter((r) => dormant.has(r.id));
    case "price_change": {
      const set = ids(alerts.priceChanges);
      return rows.filter((r) => set.has(r.id));
    }
    case "missed_payment": {
      const set = ids(alerts.missedPayments);
      return rows.filter((r) => set.has(r.id));
    }
    case "newly_detected": {
      const set = ids(alerts.newlyDetected);
      return rows.filter((r) => set.has(r.id));
    }
  }
}
