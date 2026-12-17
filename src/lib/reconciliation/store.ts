import { db } from "@/db";
import {
  transactions,
  categories,
  bankAccounts,
  bankCredentials,
  reconciliationRejections,
} from "@/db/schema";
import { and, eq, gte, inArray, isNull, or } from "drizzle-orm";
import { toRejectedPairs, type RejectedPairs } from "./rejected-pairs";
import type { ReconciliationTransaction } from "./types";

/** Rolls back a pair take when the inbox changed a row since the detector read it. */
class PairNoLongerFree extends Error {}

export interface ReconciliationStore {
  /** Rows dated within `windowDays` of today; `null` reads all history (the re-issued card history pass). */
  getRecentTransactions(windowDays: number | null): Promise<ReconciliationTransaction[]>;
  /** Every pair the user rejected; the detectors never re-propose these. */
  getRejectedPairs(): Promise<RejectedPairs>;
  getCategoryIdByName(name: string): Promise<string | null>;
  applyAutoReconciliation(args: {
    groupId: string;
    bankLumpId: string;
    cardDetailIds: string[];
    confidence: number;
    settlementCategoryId: string;
  }): Promise<void>;
  queueReconciliation(args: {
    groupId: string;
    bankLumpId: string;
    cardDetailIds: string[];
    confidence: number;
  }): Promise<void>;
  applyAutoMirror(args: {
    groupId: string;
    bankSideId: string;
    cardSideId: string;
    confidence: number;
    transferCategoryId: string;
  }): Promise<void>;
  queueMirror(args: {
    groupId: string;
    bankSideId: string;
    cardSideId: string;
    confidence: number;
  }): Promise<void>;
  applyAutoInterAccount(args: {
    groupId: string;
    outgoingSideId: string;
    incomingSideId: string;
    confidence: number;
    transferCategoryId: string;
  }): Promise<void>;
  queueInterAccount(args: {
    groupId: string;
    outgoingSideId: string;
    incomingSideId: string;
    confidence: number;
  }): Promise<void>;
  /**
   * Moves both rows into a queued pair group, taking a row from a card-bill
   * group's details if it is one; that group keeps the rest as it is. Writes
   * nothing unless both rows are still free or a `settlement_detail` at write
   * time. Returns whether the pair was queued.
   */
  queueReissuedCardPair(args: {
    groupId: string;
    txnIds: [string, string];
    confidence: number;
  }): Promise<boolean>;
}

export const drizzleReconciliationStore: ReconciliationStore = {
  async getRecentTransactions(windowDays: number | null): Promise<ReconciliationTransaction[]> {
    let since: string | undefined;
    if (windowDays !== null) {
      const cutoff = new Date();
      cutoff.setDate(cutoff.getDate() - windowDays);
      since = cutoff.toISOString().slice(0, 10);
    }

    const rows = await db
      .select({
        id: transactions.id,
        bankAccountId: transactions.bankAccountId,
        bankType: bankCredentials.bankType,
        date: transactions.date,
        chargedAmount: transactions.chargedAmount,
        description: transactions.description,
        categoryId: transactions.categoryId,
        reconciliationGroupId: transactions.reconciliationGroupId,
        reconciliationRole: transactions.reconciliationRole,
        status: transactions.status,
        installmentNumber: transactions.installmentNumber,
        installmentTotal: transactions.installmentTotal,
      })
      .from(transactions)
      .innerJoin(bankAccounts, eq(transactions.bankAccountId, bankAccounts.id))
      .innerJoin(bankCredentials, eq(bankAccounts.credentialId, bankCredentials.id))
      .where(since === undefined ? undefined : gte(transactions.date, since));

    return rows.map((row) => ({
      id: row.id,
      bankAccountId: row.bankAccountId,
      bankType: row.bankType,
      date: row.date,
      chargedAmount: Number(row.chargedAmount),
      description: row.description,
      categoryId: row.categoryId,
      reconciliationGroupId: row.reconciliationGroupId,
      reconciliationRole: row.reconciliationRole,
      status: row.status,
      installmentNumber: row.installmentNumber,
      installmentTotal: row.installmentTotal,
    }));
  },

  async getRejectedPairs(): Promise<RejectedPairs> {
    const rows = await db
      .select({ a: reconciliationRejections.txnAId, b: reconciliationRejections.txnBId })
      .from(reconciliationRejections);
    return toRejectedPairs(rows.map((r) => [r.a, r.b] as const));
  },

  async getCategoryIdByName(name: string): Promise<string | null> {
    const rows = await db
      .select({ id: categories.id })
      .from(categories)
      .where(eq(categories.name, name))
      .limit(1);
    return rows[0]?.id ?? null;
  },

  async applyAutoReconciliation(args: {
    groupId: string;
    bankLumpId: string;
    cardDetailIds: string[];
    confidence: number;
    settlementCategoryId: string;
  }): Promise<void> {
    const now = new Date();
    await db.transaction(async (tx) => {
      await tx
        .update(transactions)
        .set({
          reconciliationGroupId: args.groupId,
          reconciliationRole: "settlement_lump",
          reconciliationConfidence: args.confidence,
          reconciliationConfirmedAt: now,
          categoryId: args.settlementCategoryId,
        })
        .where(eq(transactions.id, args.bankLumpId));

      if (args.cardDetailIds.length > 0) {
        await tx
          .update(transactions)
          .set({
            reconciliationGroupId: args.groupId,
            reconciliationRole: "settlement_detail",
            reconciliationConfidence: args.confidence,
            reconciliationConfirmedAt: now,
          })
          .where(inArray(transactions.id, args.cardDetailIds));
      }
    });
  },

  async queueReconciliation(args: {
    groupId: string;
    bankLumpId: string;
    cardDetailIds: string[];
    confidence: number;
  }): Promise<void> {
    await db.transaction(async (tx) => {
      await tx
        .update(transactions)
        .set({
          reconciliationGroupId: args.groupId,
          reconciliationRole: "settlement_lump",
          reconciliationConfidence: args.confidence,
        })
        .where(eq(transactions.id, args.bankLumpId));

      if (args.cardDetailIds.length > 0) {
        await tx
          .update(transactions)
          .set({
            reconciliationGroupId: args.groupId,
            reconciliationRole: "settlement_detail",
            reconciliationConfidence: args.confidence,
          })
          .where(inArray(transactions.id, args.cardDetailIds));
      }
    });
  },

  async applyAutoMirror(args: {
    groupId: string;
    bankSideId: string;
    cardSideId: string;
    confidence: number;
    transferCategoryId: string;
  }): Promise<void> {
    const now = new Date();
    await db.transaction(async (tx) => {
      // Bank side: flip to transfer category, mark as transfer_pair, confirmed
      await tx
        .update(transactions)
        .set({
          reconciliationGroupId: args.groupId,
          reconciliationRole: "transfer_pair",
          reconciliationConfidence: args.confidence,
          reconciliationConfirmedAt: now,
          categoryId: args.transferCategoryId,
        })
        .where(eq(transactions.id, args.bankSideId));

      // Card side: mark as transfer_pair, confirmed — keep existing category
      await tx
        .update(transactions)
        .set({
          reconciliationGroupId: args.groupId,
          reconciliationRole: "transfer_pair",
          reconciliationConfidence: args.confidence,
          reconciliationConfirmedAt: now,
        })
        .where(eq(transactions.id, args.cardSideId));
    });
  },

  async queueMirror(args: {
    groupId: string;
    bankSideId: string;
    cardSideId: string;
    confidence: number;
  }): Promise<void> {
    await db.transaction(async (tx) => {
      await tx
        .update(transactions)
        .set({
          reconciliationGroupId: args.groupId,
          reconciliationRole: "transfer_pair",
          reconciliationConfidence: args.confidence,
        })
        .where(eq(transactions.id, args.bankSideId));

      await tx
        .update(transactions)
        .set({
          reconciliationGroupId: args.groupId,
          reconciliationRole: "transfer_pair",
          reconciliationConfidence: args.confidence,
        })
        .where(eq(transactions.id, args.cardSideId));
    });
  },

  async applyAutoInterAccount(args: {
    groupId: string;
    outgoingSideId: string;
    incomingSideId: string;
    confidence: number;
    transferCategoryId: string;
  }): Promise<void> {
    const now = new Date();
    await db.transaction(async (tx) => {
      // Outgoing side: flip to transfer category, mark as transfer_pair, confirmed
      await tx
        .update(transactions)
        .set({
          reconciliationGroupId: args.groupId,
          reconciliationRole: "transfer_pair",
          reconciliationConfidence: args.confidence,
          reconciliationConfirmedAt: now,
          categoryId: args.transferCategoryId,
        })
        .where(eq(transactions.id, args.outgoingSideId));

      // Incoming side: also flip to transfer category, mark as transfer_pair, confirmed
      await tx
        .update(transactions)
        .set({
          reconciliationGroupId: args.groupId,
          reconciliationRole: "transfer_pair",
          reconciliationConfidence: args.confidence,
          reconciliationConfirmedAt: now,
          categoryId: args.transferCategoryId,
        })
        .where(eq(transactions.id, args.incomingSideId));
    });
  },

  async queueInterAccount(args: {
    groupId: string;
    outgoingSideId: string;
    incomingSideId: string;
    confidence: number;
  }): Promise<void> {
    await db.transaction(async (tx) => {
      await tx
        .update(transactions)
        .set({
          reconciliationGroupId: args.groupId,
          reconciliationRole: "transfer_pair",
          reconciliationConfidence: args.confidence,
        })
        .where(eq(transactions.id, args.outgoingSideId));

      await tx
        .update(transactions)
        .set({
          reconciliationGroupId: args.groupId,
          reconciliationRole: "transfer_pair",
          reconciliationConfidence: args.confidence,
        })
        .where(eq(transactions.id, args.incomingSideId));
    });
  },

  async queueReissuedCardPair(args: {
    groupId: string;
    txnIds: [string, string];
    confidence: number;
  }): Promise<boolean> {
    return db
      .transaction(async (tx) => {
        const taken = await tx
          .update(transactions)
          .set({
            reconciliationGroupId: args.groupId,
            reconciliationRole: "reissued_card_pair",
            reconciliationConfidence: args.confidence,
            // A confirmed card-bill detail carries its group's confirmation.
            reconciliationConfirmedAt: null,
          })
          .where(
            and(
              inArray(transactions.id, args.txnIds),
              // The detector's `isFreeOrSettlementDetail`, checked again at write time.
              or(
                isNull(transactions.reconciliationGroupId),
                eq(transactions.reconciliationRole, "settlement_detail"),
              ),
            ),
          )
          .returning({ id: transactions.id });
        if (taken.length !== args.txnIds.length) throw new PairNoLongerFree();
        return true;
      })
      .catch((err: unknown) => {
        if (err instanceof PairNoLongerFree) return false;
        throw err;
      });
  },
};
