// Direct, as the file allows: it is dependency-free, and the analytics index
// would load the DB client into this pure core.
import { reversedPostingIds } from "@/lib/analytics/reversed-posting";
import { dayAtUtcMidnight } from "@/lib/calendar";
import { merchantKey, sameMerchant } from "@/lib/transaction-matching";
import type { Cadence, DetectionTransaction, PersistedRecurringPattern } from "./types";

const MS_PER_DAY = 86_400_000;

/** Nominal interval length (days) per cadence — basis for projection and the death threshold. */
const CADENCE_INTERVAL_DAYS: Record<Cadence, number> = {
  monthly: 30,
  quarterly: 91,
  annual: 365,
};

/** A series is dead once its silence reaches base × this multiplier. */
const DEATH_THRESHOLD_MULTIPLIER = 1.5;

export function cadenceIntervalDays(cadence: Cadence): number {
  return CADENCE_INTERVAL_DAYS[cadence];
}

/**
 * Silence (days) at/above which a series is dead — CONTEXT.md "death threshold".
 * monthly ~45d, quarterly ~137d, annual ~548d. The single 1.5× basis shared by
 * liveness, `detectDormant`, and `detectMissedPayments`, so a series can never be
 * dormant on one page and upcoming on another (ADR-0012).
 */
export function dormancyThreshold(cadence: Cadence): number {
  return Math.round(CADENCE_INTERVAL_DAYS[cadence] * DEATH_THRESHOLD_MULTIPLIER);
}

/**
 * A posting is a series' charge only within this factor of its reference
 * amount, either way (0.4× to 2.5×; CONTEXT.md `series charge`, #381). Well
 * outside the price-change alert's 15%, so a price that doubles still arrives,
 * while a small row against a large series, or a large one-off against a small
 * subscription, does not.
 */
export const SERIES_AMOUNT_BAND = 2.5;

/** A posting's reference is the median of up to this many previous unreversed postings. */
const REFERENCE_POSTINGS = 3;

/** Money-out charges grouped by `merchantKey` — one bucket per merchant identity. */
export type MerchantChargeIndex = Map<string, DetectionTransaction[]>;

/** Credits are never charges: the evidence read carries them only to mark reversed postings. */
export function indexChargesByMerchant(txns: readonly DetectionTransaction[]): MerchantChargeIndex {
  const index: MerchantChargeIndex = new Map();
  for (const txn of txns) {
    if (txn.chargedAmount >= 0) continue;
    const key = merchantKey(txn.description);
    if (!key) continue;
    const bucket = index.get(key);
    if (bucket) bucket.push(txn);
    else index.set(key, [txn]);
  }
  return index;
}

/**
 * Ids of the `reversed posting`s among `txns` as of `day` (YYYY-MM-DD): only
 * credits dated by then reverse anything. The pairing is analytics' own
 * (`reversedPostingIds`), so a series and the month outlook never disagree
 * about which posting was taken back.
 */
export function reversedAsOf(txns: readonly DetectionTransaction[], day: string): Set<string> {
  return reversedPostingIds(
    txns
      .filter((t) => t.date <= day)
      .map((t) => ({
        id: t.id,
        date: t.date,
        chargedAmount: t.chargedAmount,
        categoryId: t.categoryId ?? null,
        categoryType: t.categoryType ?? null,
      })),
  );
}

function median(amounts: readonly number[]): number {
  const sorted = [...amounts].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

const withinBand = (amount: number, reference: number) =>
  amount * SERIES_AMOUNT_BAND >= reference && amount <= reference * SERIES_AMOUNT_BAND;

/**
 * The one answer to "which postings are this series' charges" (CONTEXT.md
 * `series charge`), oldest first: the same `merchant identity` as `merchant`,
 * not in `reversed`, and within `SERIES_AMOUNT_BAND` of its reference. Liveness
 * evidence, the series amount and the due rule's arrivals all read it; none
 * matches postings on its own (#381).
 *
 * Matching is on `merchant` — the immutable match key — never `displayName`,
 * through the same predicate that clustered these charges into the series at
 * detection time (#237). `merchantKey` is idempotent, so a PERSISTED `merchant`
 * re-keys into the same bucket as a raw description. The index's keys are
 * scanned rather than looked up: a drifted charge sits under a different key by
 * definition.
 *
 * `reversed` is the caller's reversal view: which postings count as taken back
 * depends on the day the caller judges on.
 *
 * A posting's reference is the median of the up to 3 unreversed postings before
 * it, out-of-band ones included: not the stored `expectedAmount`, which can be
 * stale, and not a mean of accepted postings, which drifts and can lock a series
 * out after one outlier. Following every posting is what lets the reference
 * catch up with a price change beyond the band after two postings. The first
 * posting has no reference and is accepted.
 */
export function seriesCharges(
  merchant: string,
  index: MerchantChargeIndex,
  reversed: ReadonlySet<string>,
): DetectionTransaction[] {
  const postings: DetectionTransaction[] = [];
  for (const [candidateKey, charges] of index) {
    if (sameMerchant(candidateKey, merchant)) postings.push(...charges);
  }
  postings.sort((a, b) => a.date.localeCompare(b.date));

  const previous: number[] = [];
  const accepted: DetectionTransaction[] = [];
  for (const posting of postings) {
    if (reversed.has(posting.id)) continue;
    const amount = -posting.chargedAmount;
    if (previous.length === 0 || withinBand(amount, median(previous))) accepted.push(posting);
    previous.push(amount);
    if (previous.length > REFERENCE_POSTINGS) previous.shift();
  }
  return accepted;
}

/** What the window's matching charges say about one series. All-or-nothing. */
export type ChargeEvidence = {
  /** Most recent observed matching charge. */
  lastObservedChargeDate: Date;
  /** Days elapsed since that charge — CONTEXT.md "silence". */
  silenceDays: number;
  /** That charge + the cadence interval. May be in the past. */
  projectedDate: Date;
  /** Mean of the last ≤3 series charges (absolute) — CONTEXT.md "observed amount". */
  observedAmount: number;
};

/** Derived lifecycle verdict for one series. Never persisted (ADR-0012). */
export type SeriesProjection = {
  patternId: string;
  /** Silence under the death threshold. No evidence means no life. */
  isLive: boolean;
  /** null when the window holds no matching charge. */
  evidence: ChargeEvidence | null;
};

/** A forecast entry for a live series — CONTEXT.md "projected charge". */
export type ProjectedCharge = {
  patternId: string;
  /** The immutable match key. */
  merchant: string;
  /** User-set name; the UI prefers it over `merchant`. */
  displayName: string | null;
  cadence: Cadence;
  /** Last observed charge + cadence interval. In the past when the series is late but live. */
  projectedDate: Date;
  /** Mean of the last ≤3 series charges — the evidence's `observedAmount`. */
  expectedAmount: number;
  lastObservedChargeDate: Date;
};

export type UpcomingChargesForecast = {
  /** Live, non-paused series projected inside the horizon, earliest first. */
  upcoming: ProjectedCharge[];
  total: number;
};

/**
 * Horizon wide enough that every live monthly series appears exactly once:
 * a live monthly series is at most 44 days silent, so its projection lands no
 * further out than 30 days (ADR-0012).
 */
export const DEFAULT_HORIZON_DAYS = 31;

/**
 * Derives each series' liveness verdict and forecast from transaction evidence —
 * one entry per input pattern, in input order, so callers can zip the two lists.
 *
 * Evidence is the series' charges with postings reversed as of `today`: a
 * reversed posting never resets a series' silence, whichever side of a month's
 * boundary its credit falls (#381).
 *
 * Comparison uses UTC integer day-floor arithmetic, mirroring the `datesWithin`
 * semantics in src/lib/transaction-matching/dates.ts. So `today` should be the
 * `home calendar day` at UTC midnight (`israelDayAtUtcMidnight`): a raw instant
 * floors onto its UTC day, a day behind for the first hours of each Israel day.
 */
export function projectSeries(
  patterns: readonly PersistedRecurringPattern[],
  recentTxns: readonly DetectionTransaction[],
  today: Date,
): SeriesProjection[] {
  const index = indexChargesByMerchant(recentTxns);
  const reversed = reversedAsOf(recentTxns, today.toISOString().slice(0, 10));

  return patterns.map((pattern) => {
    const observed = seriesCharges(pattern.merchant, index, reversed);

    if (observed.length === 0) {
      return { patternId: pattern.id, isLive: false, evidence: null };
    }

    const lastObservedChargeDate = dayAtUtcMidnight(observed[observed.length - 1].date);
    const silenceDays = Math.floor(
      (today.getTime() - lastObservedChargeDate.getTime()) / MS_PER_DAY,
    );

    const projectedDate = new Date(lastObservedChargeDate.getTime());
    projectedDate.setUTCDate(projectedDate.getUTCDate() + cadenceIntervalDays(pattern.cadence));

    const last3 = observed.slice(-3).map((txn) => Math.abs(txn.chargedAmount));

    return {
      patternId: pattern.id,
      isLive: silenceDays < dormancyThreshold(pattern.cadence),
      evidence: {
        lastObservedChargeDate,
        silenceDays,
        projectedDate,
        observedAmount: last3.reduce((sum, amount) => sum + amount, 0) / last3.length,
      },
    };
  });
}

/**
 * The upcoming-charges forecast: live, non-paused series whose projected charge
 * lands within `horizonDays`. A projection already in the past (the series is
 * late but not yet dead) is kept and sorts first — "expected any day".
 *
 * Paused series are excluded here rather than treated as dead: pausing is a user
 * decision to stop forecasting, not evidence that the charges stopped.
 */
export function projectUpcomingCharges(
  patterns: PersistedRecurringPattern[],
  recentTxns: DetectionTransaction[],
  today: Date,
  horizonDays: number = DEFAULT_HORIZON_DAYS,
): UpcomingChargesForecast {
  const projections = projectSeries(patterns, recentTxns, today);
  const upcoming: ProjectedCharge[] = [];

  patterns.forEach((pattern, i) => {
    const { isLive, evidence } = projections[i];
    if (pattern.status !== "active" || !isLive || !evidence) return;

    const daysUntilProjected = cadenceIntervalDays(pattern.cadence) - evidence.silenceDays;
    if (daysUntilProjected > horizonDays) return;

    upcoming.push({
      patternId: pattern.id,
      merchant: pattern.merchant,
      displayName: pattern.displayName,
      cadence: pattern.cadence,
      projectedDate: evidence.projectedDate,
      expectedAmount: evidence.observedAmount,
      lastObservedChargeDate: evidence.lastObservedChargeDate,
    });
  });

  upcoming.sort((a, b) => a.projectedDate.getTime() - b.projectedDate.getTime());

  return {
    upcoming,
    total: upcoming.reduce((sum, charge) => sum + charge.expectedAmount, 0),
  };
}
