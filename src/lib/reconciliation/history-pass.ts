import { applyReissuedCardPair } from "./apply-reissued-card";
import { detectReissuedCardPair } from "./detect-reissued-card";
import type { ReconciliationStore } from "./store";

export type HistoryPassResult = {
  /** Pairs the detector proposes over all history now. */
  found: number;
  /** Of those, pairs with a row a card-bill group holds as a detail. */
  heldByCardBills: number;
  /** Pairs written to the inbox: 0 in a dry run. */
  queued: number;
};

/**
 * The one-off re-issued card pass over all history (owner decision on #418),
 * run by the owner after migration 0012 so pairs whose rows arrived before
 * the detector existed, or before it could take a card-bill detail, are
 * offered too. The same detector and queue write as a sync, over every row
 * instead of the sync's 90 days: it only queues, so a pair moves no figure
 * until the owner confirms it. A queued, confirmed or rejected pair is never
 * found again, so a second run queues nothing new.
 */
export async function reissuedCardHistoryPass(
  store: ReconciliationStore,
  mode: "dry-run" | "apply",
): Promise<HistoryPassResult> {
  const candidates = detectReissuedCardPair(
    await store.getRecentTransactions(null),
    await store.getRejectedPairs(),
  );
  const heldByCardBills = candidates.filter((c) =>
    c.sides.some((s) => s.reconciliationRole === "settlement_detail"),
  ).length;
  const queued = mode === "apply" ? (await applyReissuedCardPair(candidates, store)).queued : 0;
  return { found: candidates.length, heldByCardBills, queued };
}
