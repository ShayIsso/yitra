/**
 * Drizzle-backed implementation of InboxStore.
 * Also exports the query used by the /reconciliation page.
 */

import { db } from "@/db";
import {
  transactions,
  categories,
  bankAccounts,
  bankCredentials,
  categoryRules,
} from "@/db/schema";
import { and, eq, isNull, inArray, notInArray, or, asc, sql } from "drizzle-orm";
import { supersedeOpenSuggestions } from "@/lib/ai-categorization";
import type { CategorySource } from "@/lib/merchant-memory";
import type {
  GroupRelease,
  InboxStore,
  InboxTransaction,
  ReleaseIntent,
  TransferFlip,
} from "./inbox-ops";
import type { RejectedPair } from "./rejected-pairs";
import { RECONCILIATION_CATEGORY_NAMES } from "./category-names";
import { recordRejections } from "./rejection-writes";
import { keptReissuedCardSide, type ReissuedCardSide } from "./reissued-card";
import type { CategoryType, ReconciliationRole } from "./types";
import type { CategoryRule } from "@/lib/categories/rules";

// ── Row shape returned by the inbox query ───────────────────────────────────

export type InboxRow = {
  id: string;
  bankAccountId: string;
  bankType: string;
  accountNumber: string;
  credentialDisplayName: string;
  date: string;
  description: string;
  chargedAmount: number;
  categoryId: string | null;
  categoryName: string | null;
  categorySource: CategorySource | null;
  reconciliationGroupId: string;
  reconciliationRole: ReconciliationRole;
  reconciliationConfidence: number;
  reconciliationConfirmedAt: Date | null;
  createdAt: Date;
  /** Of a re-issued card pair, whether this row stays on approval; null for any other role. */
  reissuedCardKept: boolean | null;
};

/**
 * Per row, what `keptReissuedCardSide` reads: whether its account holds a
 * later installment of the same plan, and when the account's activity begins.
 * "Same plan" is the same description, installment total and charged amount,
 * with a higher installment number on a later date: another plan at the same
 * merchant and term with a different amount is not this plan's continuation.
 * A later installment that differs by rounding is not evidence either; the
 * newer-account fallback decides then.
 *
 * The outer columns are qualified by hand: drizzle renders a column inside a
 * select's `sql` unqualified, which the subquery would resolve to its own row.
 */
async function readReissuedCardSides(txnIds: string[]): Promise<ReissuedCardSide[]> {
  if (txnIds.length === 0) return [];
  return db
    .select({
      id: transactions.id,
      bankAccountId: transactions.bankAccountId,
      laterInstallment: sql<boolean>`exists (
        select 1 from ${transactions} later
        where later.bank_account_id = ${transactions}.bank_account_id
          and later.description = ${transactions}.description
          and later.installment_total = ${transactions}.installment_total
          and later.charged_amount = ${transactions}.charged_amount
          and later.installment_number > ${transactions}.installment_number
          and later.date > ${transactions}.date
      )`,
      accountEarliest: sql<string>`(
        select min(earliest.date)::text from ${transactions} earliest
        where earliest.bank_account_id = ${transactions}.bank_account_id
      )`,
    })
    .from(transactions)
    .where(inArray(transactions.id, txnIds));
}

/** Thrown inside `confirmGroup`'s transaction to write nothing. */
class NothingFlipped extends Error {}

/** Kept (true) or duplicate (false) per row; a pair that has lost a row has neither. */
async function reissuedCardKeptMarks(
  rows: { id: string; groupId: string }[],
): Promise<Map<string, boolean>> {
  const sides = await readReissuedCardSides(rows.map((r) => r.id));
  const groupOf = new Map(rows.map((r) => [r.id, r.groupId]));
  const byGroup = new Map<string, ReissuedCardSide[]>();
  for (const side of sides) {
    const groupId = groupOf.get(side.id)!;
    byGroup.set(groupId, [...(byGroup.get(groupId) ?? []), side]);
  }
  const kept = new Map<string, boolean>();
  for (const pair of byGroup.values()) {
    if (pair.length !== 2) continue;
    const keptId = keptReissuedCardSide(pair[0], pair[1]).id;
    for (const side of pair) kept.set(side.id, side.id === keptId);
  }
  return kept;
}

// ── Pending inbox query ──────────────────────────────────────────────────────

/**
 * Fetches all transactions pending reconciliation review:
 * - reconciliationGroupId IS NOT NULL
 * - reconciliationConfirmedAt IS NULL (not yet approved)
 */
export async function getPendingInboxRows(): Promise<InboxRow[]> {
  const rows = await db
    .select({
      id: transactions.id,
      bankAccountId: transactions.bankAccountId,
      bankType: bankCredentials.bankType,
      accountNumber: bankAccounts.accountNumber,
      credentialDisplayName: bankCredentials.displayName,
      date: transactions.date,
      description: transactions.description,
      chargedAmount: transactions.chargedAmount,
      categoryId: transactions.categoryId,
      categoryName: categories.name,
      categorySource: transactions.categorySource,
      reconciliationGroupId: transactions.reconciliationGroupId,
      reconciliationRole: transactions.reconciliationRole,
      reconciliationConfidence: transactions.reconciliationConfidence,
      reconciliationConfirmedAt: transactions.reconciliationConfirmedAt,
      createdAt: transactions.createdAt,
    })
    .from(transactions)
    .leftJoin(categories, eq(transactions.categoryId, categories.id))
    .innerJoin(bankAccounts, eq(transactions.bankAccountId, bankAccounts.id))
    .innerJoin(bankCredentials, eq(bankAccounts.credentialId, bankCredentials.id))
    .where(isNull(transactions.reconciliationConfirmedAt))
    // Only rows that belong to a reconciliation group
    .then((rows) => rows.filter((r) => r.reconciliationGroupId !== null));

  const pending = rows.filter(
    (r) => r.reconciliationGroupId && r.reconciliationRole && r.reconciliationConfidence,
  );
  const kept = await reissuedCardKeptMarks(
    pending
      .filter((r) => r.reconciliationRole === "reissued_card_pair")
      .map((r) => ({ id: r.id, groupId: r.reconciliationGroupId! })),
  );

  return pending.map((r) => ({
    id: r.id,
    bankAccountId: r.bankAccountId,
    bankType: r.bankType,
    accountNumber: r.accountNumber,
    credentialDisplayName: r.credentialDisplayName,
    date: r.date,
    description: r.description,
    chargedAmount: Number(r.chargedAmount),
    categoryId: r.categoryId,
    categoryName: r.categoryName ?? null,
    categorySource: r.categorySource,
    reconciliationGroupId: r.reconciliationGroupId!,
    reconciliationRole: r.reconciliationRole!,
    reconciliationConfidence: Number(r.reconciliationConfidence),
    reconciliationConfirmedAt: r.reconciliationConfirmedAt,
    createdAt: r.createdAt,
    reissuedCardKept: kept.get(r.id) ?? null,
  }));
}

/**
 * Count distinct pending reconciliation groups (for dashboard strip + sidebar badge).
 */
export async function getPendingGroupCount(): Promise<number> {
  const rows = await db
    .select({ groupId: transactions.reconciliationGroupId })
    .from(transactions)
    .where(isNull(transactions.reconciliationConfirmedAt))
    .then((rows) => rows.filter((r) => r.groupId !== null));

  const distinct = new Set(rows.map((r) => r.groupId));
  return distinct.size;
}

// ── InboxStore (Drizzle) ──────────────────────────────────────────────────────

const memberColumns = {
  id: transactions.id,
  bankAccountId: transactions.bankAccountId,
  bankType: bankCredentials.bankType,
  date: transactions.date,
  description: transactions.description,
  chargedAmount: transactions.chargedAmount,
  categoryId: transactions.categoryId,
  categorySource: transactions.categorySource,
  reconciliationGroupId: transactions.reconciliationGroupId,
  reconciliationRole: transactions.reconciliationRole,
  reconciliationConfidence: transactions.reconciliationConfidence,
  reconciliationConfirmedAt: transactions.reconciliationConfirmedAt,
  createdAt: transactions.createdAt,
};

function rowToInboxTxn(r: {
  id: string;
  bankAccountId: string;
  bankType: string;
  date: string;
  description: string;
  chargedAmount: unknown;
  categoryId: string | null;
  categorySource: CategorySource | null;
  reconciliationGroupId: string | null;
  reconciliationRole: string | null;
  reconciliationConfidence: number | null;
  reconciliationConfirmedAt: Date | null;
  createdAt: Date;
}): InboxTransaction {
  return {
    id: r.id,
    bankAccountId: r.bankAccountId,
    bankType: r.bankType,
    date: r.date,
    description: r.description,
    chargedAmount: Number(r.chargedAmount),
    categoryId: r.categoryId,
    categorySource: r.categorySource,
    reconciliationGroupId: r.reconciliationGroupId,
    reconciliationRole: r.reconciliationRole as InboxTransaction["reconciliationRole"],
    reconciliationConfidence: r.reconciliationConfidence,
    reconciliationConfirmedAt: r.reconciliationConfirmedAt,
    createdAt: r.createdAt,
  };
}

export const drizzleInboxStore: InboxStore = {
  async getGroupMembers(groupId: string): Promise<InboxTransaction[]> {
    const rows = await db
      .select(memberColumns)
      .from(transactions)
      .innerJoin(bankAccounts, eq(transactions.bankAccountId, bankAccounts.id))
      .innerJoin(bankCredentials, eq(bankAccounts.credentialId, bankCredentials.id))
      .where(eq(transactions.reconciliationGroupId, groupId));
    return rows.map(rowToInboxTxn);
  },

  async getGroupMembersByIds(groupIds: string[]): Promise<Map<string, InboxTransaction[]>> {
    if (groupIds.length === 0) return new Map();
    const rows = await db
      .select(memberColumns)
      .from(transactions)
      .innerJoin(bankAccounts, eq(transactions.bankAccountId, bankAccounts.id))
      .innerJoin(bankCredentials, eq(bankAccounts.credentialId, bankCredentials.id))
      .where(inArray(transactions.reconciliationGroupId, groupIds));

    const map = new Map<string, InboxTransaction[]>();
    for (const row of rows) {
      const txn = rowToInboxTxn(row);
      if (!txn.reconciliationGroupId) continue;
      const arr = map.get(txn.reconciliationGroupId) ?? [];
      arr.push(txn);
      map.set(txn.reconciliationGroupId, arr);
    }
    return map;
  },

  async confirmGroup(
    groupId: string,
    now: Date,
    flips: TransferFlip[],
    release?: GroupRelease,
  ): Promise<void> {
    await db
      .transaction(async (tx) => {
        await tx
          .update(transactions)
          .set({ reconciliationConfirmedAt: now })
          .where(eq(transactions.reconciliationGroupId, groupId));
        const flippedIds: string[] = [];
        for (const flip of flips) {
          const flipped = await tx
            .update(transactions)
            .set({ categoryId: flip.categoryId, categorySource: flip.categorySource })
            .where(
              and(
                eq(transactions.id, flip.txnId),
                eq(transactions.reconciliationGroupId, groupId),
                flip.keepUserCategory
                  ? or(
                      isNull(transactions.categorySource),
                      notInArray(transactions.categorySource, ["user", "memory"]),
                    )
                  : undefined,
              ),
            )
            .returning({ id: transactions.id });
          flippedIds.push(...flipped.map((f) => f.id));
        }
        // A duplicate cleared by id since approval read it was not flipped:
        // confirming or releasing the rest would leave both rows counting.
        if (release && flippedIds.length === 0) throw new NothingFlipped();
        if (flippedIds.length > 0) await supersedeOpenSuggestions(flippedIds, tx);
        if (release && release.txnIds.length > 0) {
          await recordRejections(tx, release.rejections);
          await tx
            .update(transactions)
            .set({
              reconciliationGroupId: null,
              reconciliationRole: null,
              reconciliationConfidence: null,
              reconciliationConfirmedAt: null,
            })
            .where(
              and(
                inArray(transactions.id, release.txnIds),
                eq(transactions.reconciliationGroupId, groupId),
              ),
            );
        }
      })
      .catch((err: unknown) => {
        if (!(err instanceof NothingFlipped)) throw err;
      });
  },

  async clearGroup(groupIds: string[], rejections: RejectedPair[] = []): Promise<void> {
    await db.transaction(async (tx) => {
      await recordRejections(tx, rejections);
      for (const groupId of groupIds) {
        await tx
          .update(transactions)
          .set({
            reconciliationGroupId: null,
            reconciliationRole: null,
            reconciliationConfidence: null,
            reconciliationConfirmedAt: null,
          })
          .where(eq(transactions.reconciliationGroupId, groupId));
      }
    });
  },

  async clearRows(txnIds: string[], rejections: RejectedPair[] = []): Promise<void> {
    if (txnIds.length === 0) return;
    await db.transaction(async (tx) => {
      await recordRejections(tx, rejections);
      await tx
        .update(transactions)
        .set({
          reconciliationGroupId: null,
          reconciliationRole: null,
          reconciliationConfidence: null,
          reconciliationConfirmedAt: null,
        })
        .where(inArray(transactions.id, txnIds));
    });
  },

  async setCategory(
    txnId: string,
    categoryId: string | null,
    intent: ReleaseIntent,
  ): Promise<void> {
    // Reconciliation re-runs the rule engine on split/edit rows, so a non-null
    // result is rule-sourced (ADR-0010); clearing resets provenance to NULL.
    // Memory is deliberately NOT consulted here in this slice (issue #135).
    const writable = or(
      isNull(transactions.categorySource),
      notInArray(transactions.categorySource, ["user", "memory"]),
      // By category name, in the write: undo has already cleared the
      // reconciliation columns, so nothing on the row says what wrote its category.
      intent === "undo"
        ? inArray(
            transactions.categoryId,
            db
              .select({ id: categories.id })
              .from(categories)
              .where(inArray(categories.name, [...RECONCILIATION_CATEGORY_NAMES])),
          )
        : undefined,
    );
    await db.transaction(async (tx) => {
      const written = await tx
        .update(transactions)
        .set({ categoryId, categorySource: categoryId === null ? null : "rule" })
        .where(
          and(
            eq(transactions.id, txnId),
            writable,
            // A sync can take a card-bill detail into a re-issued card pair
            // between a reject's read and this reset; a waiting proposal is
            // never re-typed. No flow resets a row while it sits in one.
            // Compared as text, NULL-safe: every reject and undo runs this
            // write, and binding the enum value fails on a database without
            // migration 0012.
            sql`${transactions.reconciliationRole}::text is distinct from 'reissued_card_pair'`,
          ),
        )
        .returning({ id: transactions.id });
      if (categoryId !== null && written.length > 0) await supersedeOpenSuggestions([txnId], tx);
    });
  },

  async getCategoryType(categoryId: string): Promise<CategoryType | null> {
    const [row] = await db
      .select({ type: categories.type })
      .from(categories)
      .where(eq(categories.id, categoryId))
      .limit(1);
    return row?.type ?? null;
  },

  async getCategoryIdByName(name: string): Promise<string | null> {
    const rows = await db
      .select({ id: categories.id })
      .from(categories)
      .where(eq(categories.name, name))
      .limit(1);
    return rows[0]?.id ?? null;
  },

  getReissuedCardSides: readReissuedCardSides,

  async getRulesOrderedByPriority(): Promise<CategoryRule[]> {
    // Lower priority number = higher priority (verified by reading categorize() in rules.ts:
    // it sorts desc by priority, so highest number wins — but we fetch all and pass to categorize)
    const rows = await db.select().from(categoryRules).orderBy(asc(categoryRules.priority));
    return rows.map((r) => ({
      id: r.id,
      categoryId: r.categoryId,
      matchType: r.matchType,
      pattern: r.pattern,
      priority: r.priority,
    }));
  },
};
