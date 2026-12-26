import { db } from "@/db";
import type * as schema from "@/db/schema";
import { evidenceSince } from "./evidence-window";
import { transactions, recurringExpenses, recurringPayments, categories } from "@/db/schema";
import { and, or, eq, gt, gte, lt, ne, isNull, notInArray } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { SeriesPayment, SeriesPaymentStore, SettledPayment } from "./payments";
import type {
  DetectionTransaction,
  RecurringPattern,
  PersistedRecurringPattern,
  SeriesIdentity,
} from "./types";

// ── Store interface ───────────────────────────────────────────────────────────

export interface RecurringStore {
  /**
   * Fetches the evidence rows (`readDetectionEvidence`): money-out rows, plus
   * the expense-typed credits that mark reversed postings, from 18 months
   * before `asOf` on. A read that judges liveness anchors it with
   * `evidenceAsOf` (#401); detection, which runs right after a sync, at now.
   */
  getTransactionsForDetection(asOf: Date): Promise<DetectionTransaction[]>;

  /**
   * Upserts a detected pattern keyed on patternFingerprint.
   * On conflict: update expectedAmount, nextExpectedDate, lastMatchedTxnId, updatedAt.
   * DO NOT overwrite status — preserves user-set paused/canceled state.
   */
  upsertPattern(pattern: RecurringPattern): Promise<void>;

  /**
   * All non-canceled patterns as the anomaly detectors need them. Mirrors the
   * row→pattern mapping in the subscriptions page exactly (#196 attention
   * count), so a pattern that would render an alert there is never miscounted
   * here. `occurrenceDates` is not a DB column — detectors never read it, so
   * it comes back empty.
   */
  getPersistedPatterns(): Promise<PersistedRecurringPattern[]>;

  /**
   * The identity of every persisted series — canceled rows INCLUDED, unlike
   * `getPersistedPatterns`.
   *
   * The write path remaps detected candidates onto these, so canceled series must
   * be visible. Matching only live rows was the alternative, and it lets a
   * dismissed series come back the moment its descriptor drifts: detection mints
   * a fresh active row under the new key, dodging the upsert's promise never to
   * revive a user-retired one. A merchant the user dismissed keeps charging —
   * that is the normal case, not evidence the dismissal was wrong.
   */
  getSeriesIdentities(): Promise<SeriesIdentity[]>;
}

// ── Drizzle implementation ────────────────────────────────────────────────────

/**
 * The evidence rows dated `since` (YYYY-MM-DD) or later, with their category:
 *  - money-OUT, non-internal rows: chargedAmount < 0 and the category type is
 *    NOT transfer/ignore/investment. Uncategorized rows are KEPT, since most
 *    subscriptions are uncategorized before rules exist. Detection and the
 *    series' charges read only these.
 *  - expense-typed credits, which only mark a debit a `reversed posting`
 *    (#381): one reversed in the next month's first days is no evidence.
 */
export async function readDetectionEvidence(
  database: PostgresJsDatabase<typeof schema>,
  since: string,
): Promise<DetectionTransaction[]> {
  const rows = await database
    .select({
      id: transactions.id,
      description: transactions.description,
      chargedAmount: transactions.chargedAmount,
      date: transactions.date,
      categoryId: transactions.categoryId,
      categoryType: categories.type,
      reconciliationRole: transactions.reconciliationRole,
      customDescription: transactions.customDescription,
      paysSeriesId: recurringPayments.recurringExpenseId,
      settlesOn: recurringPayments.settlesOn,
    })
    .from(transactions)
    .leftJoin(categories, eq(transactions.categoryId, categories.id))
    .leftJoin(recurringPayments, eq(recurringPayments.transactionId, transactions.id))
    .where(
      and(
        gte(transactions.date, since),
        or(
          and(
            lt(transactions.chargedAmount, "0"),
            or(
              isNull(categories.type),
              notInArray(categories.type, ["transfer", "ignore", "investment"]),
            ),
          ),
          and(gt(transactions.chargedAmount, "0"), eq(categories.type, "expense")),
        ),
      ),
    )
    // Detection is order-sensitive at the margins (greedy clustering, and the
    // first-match-wins amount buckets), so an unordered scan could shift a
    // verdict between syncs over identical data.
    .orderBy(transactions.date, transactions.id);

  return rows.map((row) => ({
    id: row.id,
    description: row.description,
    chargedAmount: Number(row.chargedAmount),
    date: row.date,
    categoryId: row.categoryId,
    categoryType: row.categoryType,
    reconciliationRole: row.reconciliationRole ?? undefined,
    customDescription: row.customDescription ?? undefined,
    paysSeriesId: row.paysSeriesId ?? undefined,
    settlesOn: row.settlesOn ?? undefined,
  }));
}

export const drizzleRecurringStore: RecurringStore = {
  async getTransactionsForDetection(asOf: Date): Promise<DetectionTransaction[]> {
    return readDetectionEvidence(db, evidenceSince(asOf));
  },

  async upsertPattern(pattern: RecurringPattern): Promise<void> {
    const nextDateStr = pattern.nextExpectedDate.toISOString().slice(0, 10);
    const now = new Date();

    await db
      .insert(recurringExpenses)
      .values({
        patternFingerprint: pattern.patternFingerprint,
        merchant: pattern.merchant,
        expectedAmount: String(pattern.expectedAmount),
        expectedCadence: pattern.cadence,
        nextExpectedDate: nextDateStr,
        lastMatchedTxnId: pattern.lastMatchedTxnId,
        status: "active",
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: recurringExpenses.patternFingerprint,
        set: {
          // Update dynamic fields only — DO NOT touch status (preserves canceled/paused)
          // DO NOT touch confirmedAt — preserves user review state across re-detection
          expectedAmount: String(pattern.expectedAmount),
          nextExpectedDate: nextDateStr,
          lastMatchedTxnId: pattern.lastMatchedTxnId,
          updatedAt: now,
        },
      });
  },

  async getSeriesIdentities(): Promise<SeriesIdentity[]> {
    const rows = await db
      .select({
        merchant: recurringExpenses.merchant,
        cadence: recurringExpenses.expectedCadence,
      })
      .from(recurringExpenses)
      .orderBy(recurringExpenses.merchant);

    return rows;
  },

  async getPersistedPatterns(): Promise<PersistedRecurringPattern[]> {
    const rows = await db
      .select({
        id: recurringExpenses.id,
        merchant: recurringExpenses.merchant,
        displayName: recurringExpenses.displayName,
        expectedAmount: recurringExpenses.expectedAmount,
        cadence: recurringExpenses.expectedCadence,
        nextExpectedDate: recurringExpenses.nextExpectedDate,
        status: recurringExpenses.status,
        confirmedAt: recurringExpenses.confirmedAt,
        patternFingerprint: recurringExpenses.patternFingerprint,
        lastMatchedTxnId: recurringExpenses.lastMatchedTxnId,
      })
      .from(recurringExpenses)
      .where(ne(recurringExpenses.status, "canceled"));

    return rows.map((row) => ({
      id: row.id,
      merchant: row.merchant,
      displayName: row.displayName ?? null,
      expectedAmount: Number(row.expectedAmount),
      cadence: row.cadence,
      occurrenceDates: [],
      lastMatchedTxnId: row.lastMatchedTxnId ?? "",
      patternFingerprint: row.patternFingerprint,
      nextExpectedDate: new Date(row.nextExpectedDate),
      status: row.status,
      confirmedAt: row.confirmedAt ?? null,
    }));
  },
};

/** Links a transaction to a series; false, writing nothing, when it already pays one. */
export async function insertSeriesPayment(
  database: PostgresJsDatabase<typeof schema>,
  { seriesId, transactionId, settlesOn }: SettledPayment,
): Promise<boolean> {
  const written = await database
    .insert(recurringPayments)
    .values({ transactionId, recurringExpenseId: seriesId, settlesOn })
    .onConflictDoNothing()
    .returning({ transactionId: recurringPayments.transactionId });
  return written.length > 0;
}

/** Undoes a link. Both ids are asked for, so a stale page can't undo a link made since. */
export async function deleteSeriesPayment(
  database: PostgresJsDatabase<typeof schema>,
  { seriesId, transactionId }: SeriesPayment,
): Promise<void> {
  await database
    .delete(recurringPayments)
    .where(
      and(
        eq(recurringPayments.transactionId, transactionId),
        eq(recurringPayments.recurringExpenseId, seriesId),
      ),
    );
}

/**
 * The user's cancel. The series' links go with it: nothing reads a canceled
 * series, so its payments would stay out of detection and every other offer
 * with no way to free them (#444).
 */
export async function cancelSeries(
  id: string,
  database: PostgresJsDatabase<typeof schema> = db,
): Promise<void> {
  await database.transaction(async (tx) => {
    await tx
      .update(recurringExpenses)
      .set({ status: "canceled", updatedAt: new Date() })
      .where(eq(recurringExpenses.id, id));
    await tx.delete(recurringPayments).where(eq(recurringPayments.recurringExpenseId, id));
  });
}

export const drizzleSeriesPaymentStore = {
  getPersistedPatterns: drizzleRecurringStore.getPersistedPatterns,
  getTransactionsForDetection: drizzleRecurringStore.getTransactionsForDetection,
  linkPayment: (payment: SettledPayment) => insertSeriesPayment(db, payment),
  unlinkPayment: (payment: SeriesPayment) => deleteSeriesPayment(db, payment),
} satisfies SeriesPaymentStore & Record<string, unknown>;
