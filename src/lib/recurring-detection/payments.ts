import { byDateThenId } from "@/lib/analytics/reversed-posting";
import { israelCalendarDay, israelDayAtUtcMidnight, type SyncDay } from "@/lib/calendar";
import { evidenceAsOf } from "./evidence-window";
import { pricedCharges, seriesView } from "./project";
import type { RecurringStore } from "./store";
import type { DetectionTransaction, PersistedRecurringPattern } from "./types";

/** A row the user may say paid a series' charge (CONTEXT.md "paid another way"). */
export type PaymentCandidate = {
  id: string;
  description: string;
  /** YYYY-MM-DD. */
  date: string;
  /** Positive shekels. */
  amount: number;
  /** Same category and amount as the series' last charge. Only ever a suggestion (#444). */
  likely: boolean;
};

export type SeriesPayment = { seriesId: string; transactionId: string };

export type SeriesPaymentStore = Pick<
  RecurringStore,
  "getPersistedPatterns" | "getTransactionsForDetection"
> & {
  /** False when the transaction already pays a series. */
  linkPayment(payment: SeriesPayment): Promise<boolean>;
};

const agorot = (amount: number) => Math.round(Math.abs(amount) * 100);

/**
 * The rows that could have paid the series' missing charge, likeliest first:
 * money-out evidence rows since its last charge, through the home calendar day,
 * that no series has as its charge. A reversed row paid nothing, and a flagged
 * settlement lump is a card bill whose rows are here one by one.
 */
export function paymentCandidates(
  series: PersistedRecurringPattern,
  patterns: readonly PersistedRecurringPattern[],
  evidence: readonly DetectionTransaction[],
  now: Date,
): PaymentCandidate[] {
  const today = israelCalendarDay(now);
  const view = seriesView(evidence, israelDayAtUtcMidnight(now));
  const taken = new Set(patterns.flatMap((p) => view.postings(p).charges.map((t) => t.id)));
  const past = view.postings(series).charges.filter((t) => t.date <= today);
  const since = past.at(-1)?.date ?? "";
  const model = pricedCharges(past).at(-1);

  const sameCategory = (t: DetectionTransaction) =>
    model?.categoryId != null && t.categoryId === model.categoryId;
  const amountGap = (t: DetectionTransaction) =>
    Math.abs(agorot(t.chargedAmount) - agorot(model?.chargedAmount ?? series.expectedAmount));
  const likely = (t: DetectionTransaction) => sameCategory(t) && amountGap(t) === 0;

  return evidence
    .filter(
      (t) =>
        t.chargedAmount < 0 &&
        t.date > since &&
        t.date <= today &&
        t.paysSeriesId === undefined &&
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
      amount: Math.abs(t.chargedAmount),
      likely: likely(t),
    }));
}

/**
 * Links a transaction to the series charge it paid, only when it is one the
 * series would be offered: the client's id is not trusted to be spend, or free.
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
  const series = patterns.find((p) => p.id === payment.seriesId);
  const offered =
    series !== undefined &&
    paymentCandidates(series, patterns, evidence, now).some((c) => c.id === payment.transactionId);
  if (!offered) return "not-a-candidate";
  return (await store.linkPayment(payment)) ? "linked" : "already-linked";
}
