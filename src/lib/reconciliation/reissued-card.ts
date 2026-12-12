/**
 * Which row of a `re-issued card pair` (CONTEXT.md) stays. Pure and
 * dependency-free: approval and the inbox card read the same answer.
 */

export type ReissuedCardSide = {
  id: string;
  bankAccountId: string;
  /**
   * The account holds a later installment of the same plan: same description,
   * installment total and charged amount, a higher number on a later date.
   */
  laterInstallment: boolean;
  /** The account's earliest stored transaction, YYYY-MM-DD: when its activity begins in the data. */
  accountEarliest: string;
};

/**
 * A group of `re-issued card pair` rows, whatever its size: a sync can take
 * one of the two rows out from under it (an undo of the card-bill group it
 * came from clears it by id), leaving a group of one that is still the pair's.
 */
export function isReissuedCardPair(members: { reconciliationRole: string | null }[]): boolean {
  return members.length > 0 && members.every((m) => m.reconciliationRole === "reissued_card_pair");
}

/**
 * The account that goes on receiving the plan's later installments keeps its
 * row. When that can't be told (neither account, or both, holds one), the
 * newer account does: the one whose activity begins later in the data, since
 * `bank_accounts` records no creation time. Equal beginnings fall back to the
 * account id, so the answer never depends on read order.
 */
export function keptReissuedCardSide(a: ReissuedCardSide, b: ReissuedCardSide): ReissuedCardSide {
  if (a.laterInstallment !== b.laterInstallment) return a.laterInstallment ? a : b;
  if (a.accountEarliest !== b.accountEarliest) return a.accountEarliest > b.accountEarliest ? a : b;
  return a.bankAccountId > b.bankAccountId ? a : b;
}
