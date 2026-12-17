/**
 * Pure business logic for reconciliation inbox operations.
 * All functions accept a store interface — no direct DB calls here.
 * This keeps the logic testable without a real database.
 */

import { categorize, type CategoryRule } from "@/lib/categories/rules";
import { bankKindOf } from "@/lib/bank-registry";
import type { CategorySource } from "@/lib/merchant-memory";
import { TRANSFER_CATEGORY_NAME } from "./category-names";
import { isOwnAccountTransfer } from "./own-account-transfer";
import { pairsToRecordOnReject, pairsToRecordOnUndo, type RejectedPair } from "./rejected-pairs";
import { isReissuedCardPair, keptReissuedCardSide, type ReissuedCardSide } from "./reissued-card";
import type { CategoryType, ReconciliationRole } from "./types";

export type InboxTransaction = {
  id: string;
  bankAccountId: string;
  bankType: string;
  date: string; // YYYY-MM-DD
  description: string;
  chargedAmount: number;
  categoryId: string | null;
  categorySource: CategorySource | null;
  reconciliationGroupId: string | null;
  reconciliationRole: ReconciliationRole | null;
  reconciliationConfidence: number | null;
  reconciliationConfirmedAt: Date | null;
  createdAt: Date;
};

export type InboxGroup = {
  groupId: string;
  members: InboxTransaction[];
};

/**
 * A category write an approval makes: a `transfer_pair` leg becomes an
 * internal transfer. The approval is the user's decision, so it is recorded as
 * `user` provenance, never `rule`.
 */
export type TransferFlip = {
  txnId: string;
  categoryId: string;
  categorySource: "user";
  /**
   * Skip the flip if the row is `user`/`memory`-sourced at write time. Set for
   * a suspected transfer, so a category chosen after `approveGroup` read the
   * members still wins; a pair flips regardless (see `legsToFlip`).
   */
  keepUserCategory: boolean;
};

/** Rows an approval takes out of the group, and the pairs it records as rejected with them. */
export type GroupRelease = { txnIds: string[]; rejections: RejectedPair[] };

/** What a category reset is undoing: see `InboxStore.setCategory`. */
export type ReleaseIntent = "reject" | "undo";

export type InboxStore = {
  getGroupMembers(groupId: string): Promise<InboxTransaction[]>;
  getGroupMembersByIds(groupIds: string[]): Promise<Map<string, InboxTransaction[]>>;
  /**
   * Confirms every member of the group and applies `flips` in one transaction;
   * `release` then takes rows out of the group and records `rejections`, in
   * the same transaction. With a `release`, nothing at all is written unless a
   * flip was: a re-issued card pair is confirmed whole or not at all.
   */
  confirmGroup(
    groupId: string,
    now: Date,
    flips: TransferFlip[],
    release?: GroupRelease,
  ): Promise<void>;
  /** Clears the groups and persists `rejections` in the same transaction. */
  clearGroup(groupIds: string[], rejections?: RejectedPair[]): Promise<void>;
  /** Clears the rows and persists `rejections` in the same transaction. */
  clearRows(txnIds: string[], rejections?: RejectedPair[]): Promise<void>;
  /**
   * Resets the row to `categoryId` (a rule result, or null), unless it carries a
   * `user`/`memory` category at write time (the guard is in the write, so a
   * category chosen after the caller read the row still wins), nor while the
   * row sits in a `re-issued card pair`.
   * - `reject`: an unconfirmed group; reconciliation wrote nothing to release.
   * - `undo`: a confirmed group; also releases the categories reconciliation
   *   itself writes (internal transfer, card settlement), which can sit under a
   *   stale `user`/`memory` source because auto-apply leaves provenance alone.
   */
  setCategory(txnId: string, categoryId: string | null, intent: ReleaseIntent): Promise<void>;
  getCategoryIdByName(name: string): Promise<string | null>;
  getRulesOrderedByPriority(): Promise<CategoryRule[]>;
  /** What `keptReissuedCardSide` reads for each of the rows, as the data stands now. */
  getReissuedCardSides(txnIds: string[]): Promise<ReissuedCardSide[]>;
  /** Null when no such category exists. */
  getCategoryType(categoryId: string): Promise<CategoryType | null>;
};

/**
 * Identify the bankSide row in a transfer_pair group.
 *
 * Heuristic (in priority order):
 * 1. If one row has description containing "ביט" (Bit) markers, that is the cardSide;
 *    the other is bankSide.
 * 2. If both or neither have markers, prefer the row whose institution's registry
 *    `kind` is "bank" over one that is not (a card, prepaid or unknown kind alike).
 * 3. If that still does not separate them, pick the row with earlier createdAt as
 *    bankSide (deterministic tie-break).
 *
 * Rationale: A future PR may add an explicit role-side column — this heuristic
 * bridges the gap until then.
 */
export function identifyBankSide(members: InboxTransaction[]): InboxTransaction | null {
  // A singleton suspected-transfer group (AI-step routing, #148): its only member
  // is the side to flip to the transfer category on approve. Genuine pairs below.
  if (members.length === 1) return members[0];
  if (members.length !== 2) return null;
  const [a, b] = members;

  const BIT_MARKER = /ביט/i;
  const aHasBit = BIT_MARKER.test(a.description);
  const bHasBit = BIT_MARKER.test(b.description);

  // Rule 1: the non-marker row is bankSide
  if (aHasBit && !bHasBit) return b;
  if (bHasBit && !aHasBit) return a;

  // Rule 2: prefer the bank-kind row as bankSide
  const aIsBank = bankKindOf(a.bankType) === "bank";
  const bIsBank = bankKindOf(b.bankType) === "bank";
  if (aIsBank && !bIsBank) return a;
  if (bIsBank && !aIsBank) return b;

  // Rule 3: deterministic tie-break — earlier createdAt is bankSide
  return a.createdAt <= b.createdAt ? a : b;
}

/**
 * A suspected transfer whose only row is incoming. New ones are never queued
 * (#303); ones queued before that are left for a one-by-one decision.
 */
function isSingletonCredit(members: InboxTransaction[]): boolean {
  return (
    members.length === 1 &&
    members[0].reconciliationRole === "transfer_pair" &&
    members[0].chargedAmount > 0
  );
}

/** The legs an approval turns into internal transfers, and whether a `user`/`memory` category survives. */
type FlipPlan = { legs: InboxTransaction[]; keepUserCategory: boolean } | null;

function legsToFlip(members: InboxTransaction[]): FlipPlan {
  // Only a transfer_pair group is ever re-typed: P1 lumps already carry the
  // settlement category, and leftover settlement details are real card charges.
  if (!members.every((m) => m.reconciliationRole === "transfer_pair")) return null;

  // Own-account transfer (P3): like a P2 mirror, the pair has a second leg to
  // double-count against, so both legs flip whatever their source. Keeping a
  // leg's category would bring the half-flip back, and a `memory` entry keyed
  // on a `העברה מ…` descriptor can mislabel a credit as income (#342).
  if (isOwnAccountTransfer(members)) return { legs: members, keepUserCategory: false };

  const bankSide = identifyBankSide(members);
  if (!bankSide) return null;
  // A suspected transfer has no second leg to double-count against, so a
  // category the user chose (or user-tier memory applied) after it was queued
  // outranks the suspicion (#303). A P2 mirror flips its bank side regardless:
  // it is one charge seen from two accounts, so without it the charge counts twice.
  const isSuspected = members.length === 1;
  if (isSuspected && (bankSide.categorySource === "user" || bankSide.categorySource === "memory")) {
    return null;
  }
  return { legs: [bankSide], keepUserCategory: isSuspected };
}

async function confirmWithFlips(
  groupId: string,
  plan: FlipPlan,
  store: InboxStore,
  release?: GroupRelease,
): Promise<void> {
  const categoryId = plan && (await store.getCategoryIdByName(TRANSFER_CATEGORY_NAME));
  const flips: TransferFlip[] =
    plan && categoryId
      ? plan.legs.map((leg) => ({
          txnId: leg.id,
          categoryId,
          categorySource: "user",
          keepUserCategory: plan.keepUserCategory,
        }))
      : [];
  // Approving never writes merchant memory: a memory entry mapping a
  // "העברה מ…" key to an internal transfer would swallow every later credit
  // with that descriptor, salaries included (#303).
  // A release without its flip would free the kept row and record the pair
  // while the duplicate still counts: both rows counting, never proposed again.
  await store.confirmGroup(groupId, new Date(), flips, flips.length > 0 ? release : undefined);
}

async function reissuedCardKeptId(
  members: InboxTransaction[],
  store: InboxStore,
): Promise<string | null> {
  const sides = await store.getReissuedCardSides(members.map((m) => m.id));
  return sides.length === 2 ? keptReissuedCardSide(sides[0], sides[1]).id : null;
}

export const REISSUED_CARD_KEPT_CHANGED =
  "הכרטיס שהתשלום יישאר בו השתנה מאז שהעמוד נטען. בדקו שוב ואשרו מחדש.";

export const REISSUED_CARD_KEPT_NOT_COUNTED =
  "הרישום שיישאר אינו נספר בסיכומים, ולכן אי אפשר לאשר. סווגו אותו בעמוד התנועות ואשרו מחדש, או דחו את ההצעה אם כבר תיקנתם את הכפילות ידנית.";

export const REISSUED_CARD_NO_TRANSFER_CATEGORY = `אין קטגוריה "${TRANSFER_CATEGORY_NAME}" מסוג העברה, ולכן אי אפשר להוציא את הרישום הכפול מהסיכומים. הוסיפו או תקנו אותה ואשרו מחדש.`;

export const REISSUED_CARD_UNDO_WAITING =
  "העסקה נמצאת עכשיו בהצעה ממתינה לתשלום שנרשם בשני כרטיסים. ענו עליה בעמוד ההתאמות.";

export const REISSUED_CARD_INCOMPLETE =
  "אחד משני הרישומים כבר אינו בהצעה, ולכן אין מה לאשר. דחו אותה כדי להשאיר את הרישום כפי שהוא.";

/** `refused`: the approval would leave a total wrong; `error` is the owner-facing reason. */
export type ApproveResult = { error?: string; keptChanged?: true; refused?: true };

/** The flip only takes the duplicate out of the totals if its target is still typed `transfer`. */
async function hasTransferTypedCategory(store: InboxStore): Promise<boolean> {
  const id = await store.getCategoryIdByName(TRANSFER_CATEGORY_NAME);
  return id !== null && (await store.getCategoryType(id)) === "transfer";
}

/**
 * Transfer and ignore rows are invisible to every total (CONTEXT.md "category
 * type"); an uncategorized row is in none either.
 */
async function countsInTotals(row: InboxTransaction, store: InboxStore): Promise<boolean> {
  if (row.categoryId === null) return false;
  const type = await store.getCategoryType(row.categoryId);
  return type !== null && type !== "transfer" && type !== "ignore";
}

/**
 * `keptTxnId` is a re-issued card pair's kept row as the inbox card named it.
 *
 * A re-issued card pair is one charge on two card numbers, so, like a P2
 * mirror, approving flips one row whatever its source: the row the kept side
 * does not hold. Decided at approval, not when queued, so an installment that
 * arrived since on one of the cards is seen; when that answer is not the row
 * the card named, the approval is refused (`keptChanged`) rather than flip the
 * row the owner was told would stay.
 *
 * The kept row leaves the group and the pair is recorded as a `rejected pair`
 * (owner decision on #418): free again, a card-bill group can settle it, and
 * no sync proposes the pair again. The flipped row stays a confirmed group of
 * one, which an undo releases like any other.
 *
 * Refused before any write when confirming would leave a total wrong
 * (orchestrator's choice under the owner's delegation on #418): the pair has
 * lost a row, the duplicate has no internal-transfer category to become, or
 * the kept row counts in no total, so flipping the duplicate would leave the
 * charge counted nowhere. The pair stays queued.
 */
export async function approveGroup(
  groupId: string,
  store: InboxStore,
  keptTxnId?: string,
): Promise<ApproveResult> {
  const members = await store.getGroupMembers(groupId);
  if (members.length === 0) return { error: "קבוצת ההתאמה לא נמצאה" };
  if (!isReissuedCardPair(members)) {
    await confirmWithFlips(groupId, legsToFlip(members), store);
    return {};
  }
  const keptId = await reissuedCardKeptId(members, store);
  const kept = members.find((m) => m.id === keptId);
  if (!kept) return { error: REISSUED_CARD_INCOMPLETE, refused: true };
  if (keptTxnId !== undefined && kept.id !== keptTxnId) {
    return { error: REISSUED_CARD_KEPT_CHANGED, keptChanged: true };
  }
  if (!(await hasTransferTypedCategory(store))) {
    return { error: REISSUED_CARD_NO_TRANSFER_CATEGORY, refused: true };
  }
  if (!(await countsInTotals(kept, store))) {
    return { error: REISSUED_CARD_KEPT_NOT_COUNTED, refused: true };
  }
  const duplicate = members.filter((m) => m.id !== kept.id);
  await confirmWithFlips(groupId, { legs: duplicate, keepUserCategory: false }, store, {
    txnIds: [kept.id],
    rejections: duplicate.map((d): RejectedPair => [kept.id, d.id]),
  });
  return {};
}

/**
 * Approves each group in turn. A singleton credit and a re-issued card pair
 * (CONTEXT.md "re-issued card pair") are skipped, never swept in by bulk.
 */
export async function approveGroups(
  groupIds: string[],
  store: InboxStore,
): Promise<{ error?: string; skipped: string[] }> {
  const skipped: string[] = [];
  for (const groupId of groupIds) {
    const members = await store.getGroupMembers(groupId);
    if (members.length === 0) return { error: "קבוצת ההתאמה לא נמצאה", skipped };
    if (isSingletonCredit(members) || isReissuedCardPair(members)) {
      skipped.push(groupId);
      continue;
    }
    await confirmWithFlips(groupId, legsToFlip(members), store);
  }
  return { skipped };
}

async function rejectMembers(
  groupId: string,
  members: InboxTransaction[],
  rules: CategoryRule[],
  store: InboxStore,
): Promise<void> {
  // The rejected pairs are recorded with the clear, so no sync can re-propose them.
  await store.clearGroup([groupId], pairsToRecordOnReject(members));
  // A queued re-issued card pair holds the categories its rows were imported
  // with; a rule reset could leave an `ai`-categorized row uncategorized and so
  // out of Total Expenses, when rejecting must keep both rows counting.
  if (isReissuedCardPair(members)) return;
  for (const member of members) {
    await store.setCategory(member.id, categorize(member.description, rules), "reject");
  }
}

export async function rejectGroup(groupId: string, store: InboxStore): Promise<{ error?: string }> {
  const members = await store.getGroupMembers(groupId);
  if (members.length === 0) return { error: "קבוצת ההתאמה לא נמצאה" };
  await rejectMembers(groupId, members, await store.getRulesOrderedByPriority(), store);
  return {};
}

export async function rejectGroups(
  groupIds: string[],
  store: InboxStore,
): Promise<{ error?: string }> {
  const rules = await store.getRulesOrderedByPriority();
  for (const groupId of groupIds) {
    const members = await store.getGroupMembers(groupId);
    if (members.length === 0) return { error: "קבוצת ההתאמה לא נמצאה" };
    await rejectMembers(groupId, members, rules, store);
  }
  return {};
}

/**
 * Which rows an undo resets. Of a re-issued card pair only the row approval
 * flipped to an internal transfer: reconciliation wrote nothing to any other,
 * so a rule reset could only drop an `ai`-categorized row.
 */
async function releasesOnUndo(
  group: InboxTransaction[],
  store: InboxStore,
): Promise<(member: InboxTransaction) => boolean> {
  if (!isReissuedCardPair(group)) return () => true;
  const transferCategoryId = await store.getCategoryIdByName(TRANSFER_CATEGORY_NAME);
  return (member) => member.categoryId !== null && member.categoryId === transferCategoryId;
}

export async function undoTransaction(
  txnId: string,
  allGroupMembers: InboxTransaction[],
  store: InboxStore,
): Promise<{ error?: string }> {
  const txn = allGroupMembers.find((m) => m.id === txnId);
  if (!txn) return { error: "עסקה לא נמצאה" };
  if (!txn.reconciliationGroupId) return { error: "העסקה אינה חלק מקבוצת התאמה" };

  const group = allGroupMembers.filter(
    (m) => m.reconciliationGroupId === txn.reconciliationGroupId,
  );
  // A sync can take a confirmed card-bill detail into a pair after the sheet
  // offered its undo; undoing the pair instead would record it as rejected,
  // leaving the charge counted twice. A waiting pair is answered in the inbox.
  if (isReissuedCardPair(group) && txn.reconciliationConfirmedAt === null) {
    return { error: REISSUED_CARD_UNDO_WAITING };
  }
  const rules = await store.getRulesOrderedByPriority();
  const release = await releasesOnUndo(group, store);

  await store.clearRows([txnId], pairsToRecordOnUndo(txnId, group));
  if (release(txn)) {
    await store.setCategory(txnId, categorize(txn.description, rules), "undo");
  }

  const remaining = group.filter((m) => m.id !== txnId);

  if (remaining.length <= 1) {
    // Group has become a singleton (or is empty) — clear the remaining member too
    for (const rem of remaining) {
      await store.clearRows([rem.id]);
      if (release(rem)) {
        await store.setCategory(rem.id, categorize(rem.description, rules), "undo");
      }
    }
  }

  return {};
}
