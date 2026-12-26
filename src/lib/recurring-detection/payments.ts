import { byDateThenId } from "@/lib/analytics/reversed-posting";
import { dayAtUtcMidnight, israelDayAtUtcMidnight, type SyncDay } from "@/lib/calendar";
import { settledDueDate } from "./due-days";
import { evidenceAsOf } from "./evidence-window";
import {
  cadenceIntervalDays,
  chargeDay,
  isLinkedPayment,
  pricedCharges,
  seriesView,
  type SeriesView,
} from "./project";
import type { RecurringStore } from "./store";
import type { DetectionTransaction, PersistedRecurringPattern } from "./types";

/** A row the user may say paid a series' charge (CONTEXT.md "paid another way"). */
export type PaymentCandidate = {
  id: string;
  description: string;
  /** YYYY-MM-DD. */
  date: string;
  /** YYYY-MM-DD, the due day of the missing charge it would settle (#446). */
  settlesOn: string;
  /** Positive shekels. */
  amount: number;
  /** No category yet, so spent doesn't count it: linked, its charge awaits one like any other. */
  uncategorized: boolean;
  /** Same category and amount as the series' last charge. Only ever a suggestion (#444). */
  likely: boolean;
};

export type SeriesPayment = { seriesId: string; transactionId: string };

export type SettledPayment = SeriesPayment & { settlesOn: string };

export type SeriesPaymentStore = Pick<
  RecurringStore,
  "getPersistedPatterns" | "getTransactionsForDetection"
> & {
  /** False when the transaction already pays a series. */
  linkPayment(payment: SettledPayment): Promise<boolean>;
};

const MS_PER_DAY = 86_400_000;
const daysBetween = (from: string, to: string) =>
  (dayAtUtcMidnight(to).getTime() - dayAtUtcMidnight(from).getTime()) / MS_PER_DAY;
const agorot = (amount: number) => Math.round(Math.abs(amount) * 100);

/**
 * What an active series offers for "paid another way", or null while it is
 * missing no charge: its last charge through the home calendar day is a cadence
 * old, or it has none. Read from that charge, not from the projected one, which
 * the bank may list ahead past a missing one (#416); a day short of the
 * interval, since home's calendar rule calls a charge late 29 days after a 10
 * February one. A charge that bounced in a later month than the last standing
 * one is missing at once: home reads that month's charge as due again.
 *
 * The rows are those that could have paid it, likeliest first: `evidence`'s
 * money-out rows since that charge, through the home calendar day `view` was
 * built for, that no series has as its charge. A reversed row paid nothing,
 * and a flagged settlement lump is a card bill whose rows are here one by one.
 */
export function paymentOffer(
  series: PersistedRecurringPattern,
  patterns: readonly PersistedRecurringPattern[],
  evidence: readonly DetectionTransaction[],
  view: SeriesView,
): PaymentCandidate[] | null {
  if (series.status !== "active") return null;
  const today = view.today.toISOString().slice(0, 10);
  const { charges, withReversed } = view.postings(series);
  const past = charges.filter((t) => t.date <= today);
  const last = past.at(-1);
  const lastDay = last === undefined ? "" : chargeDay(last);
  const bounced = withReversed
    .filter(
      (t) =>
        view.reversed.has(t.id) &&
        t.date <= today &&
        chargeDay(t).slice(0, 7) > lastDay.slice(0, 7),
    )
    .map(chargeDay);
  const missing =
    last === undefined
      ? charges.length === 0
      : daysBetween(lastDay, today) >= cadenceIntervalDays(series.cadence) - 1;
  if (!missing && bounced.length === 0) return null;
  const since = last?.date ?? "";
  const taken = new Set(patterns.flatMap((p) => view.postings(p).charges.map((t) => t.id)));
  const own = pricedCharges(past).at(-1);
  const model = {
    categoryId: (own ?? last)?.categoryId ?? null,
    agorot: agorot(own?.chargedAmount ?? series.expectedAmount),
  };

  const sameCategory = (t: DetectionTransaction) =>
    model.categoryId !== null && t.categoryId === model.categoryId;
  const amountGap = (t: DetectionTransaction) => Math.abs(agorot(t.chargedAmount) - model.agorot);
  const likely = (t: DetectionTransaction) => sameCategory(t) && amountGap(t) === 0;

  return evidence
    .filter(
      (t) =>
        t.chargedAmount < 0 &&
        t.date > since &&
        t.date <= today &&
        !isLinkedPayment(t) &&
        (t.categoryType == null || t.categoryType === "expense") &&
        t.reconciliationRole !== "settlement_lump" &&
        !taken.has(t.id) &&
        !view.reversed.has(t.id),
    )
    .sort(
      (a, b) =>
        Number(sameCategory(b)) - Number(sameCategory(a)) ||
        amountGap(a) - amountGap(b) ||
        byDateThenId(b, a),
    )
    .map((t) => ({
      id: t.id,
      description: t.customDescription ?? t.description,
      date: t.date,
      settlesOn:
        last === undefined ? t.date : settledDueDate(lastDay, series.cadence, t.date, bounced),
      amount: Math.abs(t.chargedAmount),
      uncategorized: t.categoryType == null,
      likely: likely(t),
    }));
}

/**
 * Links a transaction to the series charge it paid, only when the series is
 * missing one and offers that transaction: the client's ids are not trusted.
 */
export async function linkSeriesPayment(
  store: SeriesPaymentStore,
  payment: SeriesPayment,
  now: Date,
  syncDay: SyncDay | null,
): Promise<"linked" | "not-a-candidate" | "already-linked"> {
  const [patterns, evidence] = await Promise.all([
    store.getPersistedPatterns(),
    store.getTransactionsForDetection(evidenceAsOf(now, syncDay)),
  ]);
  const view = seriesView(evidence, israelDayAtUtcMidnight(now));
  const series = patterns.find((p) => p.id === payment.seriesId);
  const candidate =
    series &&
    paymentOffer(series, patterns, evidence, view)?.find((c) => c.id === payment.transactionId);
  if (!candidate) return "not-a-candidate";
  const linked = await store.linkPayment({ ...payment, settlesOn: candidate.settlesOn });
  return linked ? "linked" : "already-linked";
}
