// Direct, as the file allows: it imports nothing that reaches the DB client,
// and the analytics index would load that client into this pure core.
import { byDateThenId, reversalCredits } from "@/lib/analytics/reversed-posting";
import { dayAtUtcMidnight, type SyncDay } from "@/lib/calendar";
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

/** CONTEXT.md `series charge` (#381): well outside the price-change alert's 15%. */
const SERIES_AMOUNT_BAND = 2.5;

/** A posting's reference is the median of up to this many previous unreversed postings. */
const REFERENCE_POSTINGS = 3;

/**
 * Money-out charges, each filed once: under the series the user linked it to,
 * otherwise under its `merchantKey`, one bucket per merchant identity. A linked
 * charge is therefore never another series' charge, whatever its merchant.
 */
export type ChargeIndex = {
  byMerchant: Map<string, DetectionTransaction[]>;
  bySeries: Map<string, DetectionTransaction[]>;
};

/** What the matcher needs of a series: its id for linked charges, its immutable match key for the rest. */
export type SeriesKey = Pick<PersistedRecurringPattern, "id" | "merchant">;

/** Credits are never charges: the evidence read carries them only to mark reversed postings. */
export function indexCharges(txns: readonly DetectionTransaction[]): ChargeIndex {
  const index: ChargeIndex = { byMerchant: new Map(), bySeries: new Map() };
  const file = (
    buckets: Map<string, DetectionTransaction[]>,
    key: string,
    txn: DetectionTransaction,
  ) => {
    const bucket = buckets.get(key);
    if (bucket) bucket.push(txn);
    else buckets.set(key, [txn]);
  };
  for (const txn of txns) {
    if (txn.chargedAmount >= 0) continue;
    if (txn.paysSeriesId !== undefined) {
      file(index.bySeries, txn.paysSeriesId, txn);
      continue;
    }
    const key = merchantKey(txn.description);
    if (key) file(index.byMerchant, key, txn);
  }
  return index;
}

/**
 * Ids of the `reversed posting`s among `txns` as of `day` (YYYY-MM-DD): only
 * credits dated by then reverse anything. The pairing is analytics' own, so a
 * series, the due rule and the month outlook never disagree about which
 * posting was taken back.
 */
export function reversedAsOf(txns: readonly DetectionTransaction[], day: string): Set<string> {
  return new Set(reversalCreditsAsOf(txns, day).keys());
}

/** {@link reversedAsOf}'s pairing: each reversed posting's id, mapped to its credit's. */
export function reversalCreditsAsOf(
  txns: readonly DetectionTransaction[],
  day: string,
): Map<string, string> {
  return reversalCredits(
    txns
      .filter((t) => t.date <= day)
      .map((t) => ({
        id: t.id,
        date: t.date,
        description: t.description,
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

/**
 * Inclusive at both bounds. Amounts are whole agorot and a reference at worst a
 * half agora, so ×2.5 is exact here where shekel floats would miss the bound.
 */
const withinBand = (agorot: number, reference: number) =>
  agorot * SERIES_AMOUNT_BAND >= reference && agorot <= reference * SERIES_AMOUNT_BAND;

/**
 * A series' postings as the matcher reads them, by {@link chargeDay}: `charges` are
 * its series charges; `withReversed` adds, in order, the postings `reversed`
 * names that would have been charges at their place (no reference yet, or in
 * band of it).
 */
export type SeriesPostings = {
  charges: DetectionTransaction[];
  withReversed: DetectionTransaction[];
};

/**
 * The one owner of CONTEXT.md `series charge` (#381). `reversed` is the
 * reversal view; a reversed posting never enters the reference.
 *
 * Matching is on `merchant` — the immutable match key — never `displayName`,
 * through the predicate that clustered the series at detection time (#237).
 * The index's keys are scanned rather than looked up: a drifted charge sits
 * under a different key by definition.
 *
 * The reference follows every unreversed posting, not the stored
 * `expectedAmount` (it can be stale) nor a mean of accepted postings (it drifts
 * and can lock a series out after one outlier); following the out-of-band ones
 * too is what lets it catch up with a price change beyond the band. Same-day
 * postings are read in id order, so the result never depends on the read's.
 *
 * A charge the user linked to the series (CONTEXT.md "paid another way") is a
 * charge by their word: neither merchant nor band is asked. Another merchant's
 * never enters the reference, so one odd payment can't lock out the series'
 * own; the series' own does, or linking through a price jump would keep the
 * reference at the old price for good (#444).
 */
export function seriesCharges(
  series: SeriesKey,
  index: ChargeIndex,
  reversed: ReadonlySet<string>,
): SeriesPostings {
  const isOwnMerchant = (key: string) => sameMerchant(key, series.merchant);
  const postings: DetectionTransaction[] = [...(index.bySeries.get(series.id) ?? [])];
  for (const [candidateKey, charges] of index.byMerchant) {
    if (isOwnMerchant(candidateKey)) postings.push(...charges);
  }
  postings.sort((a, b) => chargeDay(a).localeCompare(chargeDay(b)) || byDateThenId(a, b));

  const previous: number[] = [];
  const result: SeriesPostings = { charges: [], withReversed: [] };
  for (const posting of postings) {
    const agorot = Math.round(-posting.chargedAmount * 100);
    const linked = isLinkedPayment(posting);
    const inBand = linked || previous.length === 0 || withinBand(agorot, median(previous));
    if (reversed.has(posting.id)) {
      if (inBand) result.withReversed.push(posting);
      continue;
    }
    if (inBand) {
      result.charges.push(posting);
      result.withReversed.push(posting);
    }
    if (linked && !isOwnMerchant(merchantKey(posting.description))) continue;
    previous.push(agorot);
    if (previous.length > REFERENCE_POSTINGS) previous.shift();
  }
  return result;
}

/** Whether the user linked the row to the series it paid (CONTEXT.md "paid another way"). */
export const isLinkedPayment = (txn: DetectionTransaction): boolean =>
  txn.paysSeriesId !== undefined;

/**
 * The day a posting counts on in its series' schedule: the due day a linked one
 * settles (CONTEXT.md "paid another way"), otherwise its own date. Spend,
 * reversals and "last charged" read `date`, the day the money moved.
 */
export const chargeDay = (txn: DetectionTransaction): string => txn.settlesOn ?? txn.date;

/**
 * The charges that say what the series costs: its own only. A linked payment
 * settles a charge, it doesn't price it (#444).
 */
export function pricedCharges(charges: readonly DetectionTransaction[]): DetectionTransaction[] {
  return charges.filter((t) => !isLinkedPayment(t));
}

const isoDay = (date: Date): string => date.toISOString().slice(0, 10);

/**
 * The recurring evidence as the matcher reads it on one day: the merchant
 * index and the reversal view, built once for a call and read for every
 * series in it. It holds the day they were built for, and the readers judge
 * on that day, so a reversal view can never be read on another (#414).
 */
export type SeriesView = {
  /** The day judged on: the reversals are those of credits dated by it. */
  readonly today: Date;
  /** Ids of the postings reversed as of that day. */
  readonly reversed: ReadonlySet<string>;
  /** The series' postings ({@link seriesCharges}). */
  postings(series: SeriesKey): SeriesPostings;
};

/**
 * {@link SeriesView} over `txns` on `today`, the `home calendar day` at UTC
 * midnight (see {@link projectSeries}).
 */
export function seriesView(txns: readonly DetectionTransaction[], today: Date): SeriesView {
  const index = indexCharges(txns);
  const reversed = reversedAsOf(txns, isoDay(today));
  return { today, reversed, postings: (series) => seriesCharges(series, index, reversed) };
}

/** What the window's matching charges say about one series. All-or-nothing. */
export type ChargeEvidence = {
  /**
   * Most recent observed matching charge, one the bank lists ahead included:
   * a charge already in the data keeps its series live (ADR-0012, #416).
   */
  lastObservedChargeDate: Date;
  /** The latest {@link chargeDay}: what silence and the next charge count from. */
  lastChargeDay: Date;
  /**
   * The latest matching charge dated on or before today: the last charge that
   * has happened. Null when the bank lists every one ahead.
   */
  lastChargeThroughToday: Date | null;
  /**
   * Days from `lastChargeDay` to the sync day (never past today):
   * CONTEXT.md "silence". Null with no successful sync: no day has been read.
   */
  silenceDays: number | null;
  /**
   * The next charge (CONTEXT.md "projected charge"): the earliest one dated
   * after today, which the bank already lists, else the last charge + the
   * cadence interval. May be in the past.
   */
  projectedDate: Date;
  /**
   * Mean of the last ≤3 {@link pricedCharges} (absolute): the observed amount,
   * CONTEXT.md `series charge`. The stored expected amount when the window
   * holds none.
   */
  observedAmount: number;
};

/** Derived lifecycle verdict for one series. Never persisted (ADR-0012). */
export type SeriesProjection = {
  patternId: string;
  /**
   * Silence under the death threshold. No evidence means no life; with no
   * successful sync every series with evidence is live.
   */
  isLive: boolean;
  /** null when the window holds no matching charge. */
  evidence: ChargeEvidence | null;
  /**
   * The transactions the user linked to the series (CONTEXT.md "paid another
   * way") that can still be undone, newest first: those of the last two
   * cadences, enough to see the usual charge arrive after all, and any one no
   * standing charge has followed.
   */
  paidAnotherWay: DetectionTransaction[];
};

/** A forecast entry for a live series — CONTEXT.md "projected charge". */
export type ProjectedCharge = {
  patternId: string;
  /** The immutable match key. */
  merchant: string;
  /** User-set name; the UI prefers it over `merchant`. */
  displayName: string | null;
  cadence: Cadence;
  /** The evidence's `projectedDate`. In the past while the series is overdue but live. */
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
 * further out than 30 days (ADR-0012). One whose next charge the bank already
 * lists is forecast on that day instead, so it is in only when that day is.
 */
export const DEFAULT_HORIZON_DAYS = 31;

/**
 * The day silence runs to: the sync day, capped at today (a clock ahead of
 * ours). Days after it nobody has read, so they can't make a series missed or
 * dormant (#401). Null with no successful sync.
 */
function silenceEnd(today: Date, syncDay: SyncDay | null): Date | null {
  if (syncDay === null) return null;
  const synced = dayAtUtcMidnight(syncDay.israelDay);
  return synced.getTime() < today.getTime() ? synced : today;
}

/**
 * Derives each series' liveness verdict and forecast from transaction evidence —
 * one entry per input pattern, in input order, so callers can zip the two lists.
 *
 * Evidence is the series' charges with postings reversed as of `today`: a
 * reversed posting never resets a series' silence, whichever side of a month's
 * boundary its credit falls (#381). Silence runs to `syncDay` instead (#401):
 * a credit already in the data has reversed its debit whatever day the data
 * reaches, but days after the sync are unknown, not silent.
 *
 * A charge dated after today is one the bank lists ahead (#416): it keeps the
 * series live like any other, but it is the next charge, not the last one, so
 * the projection is its day; a charge dated today has happened.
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
  syncDay: SyncDay | null,
): SeriesProjection[] {
  return projectSeriesFrom(patterns, seriesView(recentTxns, today), syncDay);
}

/**
 * {@link projectSeries} over a view a caller already built, judged on the day
 * it was built for. Liveness reads the charges dated through `through`
 * (YYYY-MM-DD) when given: a caller whose reversals and postings read all the
 * evidence but whose verdict stops at a month's end (#413). A posting's
 * reference is the postings before it, so the charges up to that day are the
 * same as over evidence cut there.
 */
export function projectSeriesFrom(
  patterns: readonly PersistedRecurringPattern[],
  view: SeriesView,
  syncDay: SyncDay | null,
  through?: string,
): SeriesProjection[] {
  const { today } = view;
  const end = silenceEnd(today, syncDay);
  const todayDay = isoDay(today);

  return patterns.map((pattern) => {
    const { charges, withReversed } = view.postings(pattern);
    const interval = cadenceIntervalDays(pattern.cadence);
    const undoableFrom = isoDay(new Date(today.getTime() - 2 * interval * MS_PER_DAY));
    // Reversed ones too: the link is still there to undo.
    const paidAnotherWay = withReversed
      .filter(
        (t) =>
          isLinkedPayment(t) && (t.date >= undoableFrom || t.date >= (charges.at(-1)?.date ?? "")),
      )
      .reverse();
    const observed =
      through === undefined ? charges : charges.filter((t) => chargeDay(t) <= through);

    if (observed.length === 0) {
      return { patternId: pattern.id, isLive: false, evidence: null, paidAnotherWay };
    }

    const lastChargeDay = dayAtUtcMidnight(chargeDay(observed[observed.length - 1]));
    // By the day the money moved: a link can settle an earlier cycle than a
    // charge dated before it (#446).
    const paidDays = observed.map((t) => t.date).sort();
    const lastObservedChargeDate = dayAtUtcMidnight(paidDays[paidDays.length - 1]);
    const silenceDays =
      end === null ? null : Math.floor((end.getTime() - lastChargeDay.getTime()) / MS_PER_DAY);

    const lastPast = paidDays.findLast((day) => day <= todayDay);
    const listedAhead = observed.find((t) => t.date > todayDay);
    const lastChargeThroughToday = lastPast ? dayAtUtcMidnight(lastPast) : null;

    let projectedDate: Date;
    if (listedAhead) {
      projectedDate = dayAtUtcMidnight(listedAhead.date);
    } else {
      projectedDate = new Date(lastChargeDay.getTime());
      projectedDate.setUTCDate(projectedDate.getUTCDate() + interval);
    }

    const last3 = pricedCharges(observed)
      .slice(-3)
      .map((txn) => Math.abs(txn.chargedAmount));

    return {
      patternId: pattern.id,
      isLive: silenceDays === null || silenceDays < dormancyThreshold(pattern.cadence),
      evidence: {
        lastObservedChargeDate,
        lastChargeDay,
        lastChargeThroughToday,
        silenceDays,
        projectedDate,
        observedAmount:
          last3.length === 0
            ? pattern.expectedAmount
            : last3.reduce((sum, amount) => sum + amount, 0) / last3.length,
      },
      paidAnotherWay,
    };
  });
}

/**
 * The upcoming-charges forecast: live, non-paused series whose projected charge
 * lands within `horizonDays` of today. A projection already in the past (the
 * series is overdue but not yet dead) is kept and sorts first — "expected any
 * day".
 *
 * Paused series are excluded here rather than treated as dead: pausing is a user
 * decision to stop forecasting, not evidence that the charges stopped.
 */
export function projectUpcomingCharges(
  patterns: PersistedRecurringPattern[],
  recentTxns: DetectionTransaction[],
  today: Date,
  syncDay: SyncDay | null,
  horizonDays: number = DEFAULT_HORIZON_DAYS,
): UpcomingChargesForecast {
  const projections = projectSeries(patterns, recentTxns, today, syncDay);
  const upcoming: ProjectedCharge[] = [];

  patterns.forEach((pattern, i) => {
    const { isLive, evidence } = projections[i];
    if (pattern.status !== "active" || !isLive || !evidence) return;

    // Counted from today, not from the sync day silence runs to.
    const daysUntilProjected = Math.ceil(
      (evidence.projectedDate.getTime() - today.getTime()) / MS_PER_DAY,
    );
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
