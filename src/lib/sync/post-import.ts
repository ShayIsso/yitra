import {
  detectP1Settlement,
  applyReconciliation,
  detectP2Mirror,
  applyP2Mirror,
  detectP3InterAccount,
  applyP3InterAccount,
  detectReissuedCardPair,
  applyReissuedCardPair,
  type ReconciliationStore,
} from "@/lib/reconciliation";
import type { AiStepDeps, AiStepEvent } from "./ai-step";

export type ReconciliationSummaryEvent = {
  readonly type: "reconciliation_summary";
  readonly autoApplied: number;
  readonly queued: number;
};

export type SyncCompleteEvent = {
  readonly type: "sync_complete";
  readonly summary: { readonly total: number; readonly byBank: Record<string, number> };
};

export type PostSyncEvent = ReconciliationSummaryEvent | AiStepEvent | SyncCompleteEvent;

export interface PostImportDeps {
  readonly reconciliationStore: ReconciliationStore;
  /** Recurring detection, kept injectable so the pipeline's ordering is testable. */
  readonly runRecurring: () => Promise<unknown>;
  readonly runAiStep: (deps: AiStepDeps) => AsyncGenerator<AiStepEvent>;
  readonly ai: AiStepDeps;
  readonly importSummary: { total: number; byBank: Record<string, number> };
}

/**
 * Non-fatal, like recurring detection and the AI step: the `reissued_card_pair`
 * role needs migration 0012, and code that runs before it is applied must lose
 * only this step, never P1–P3 or `sync_complete`. Returns how many it queued.
 */
async function queueReissuedCardPairs(store: ReconciliationStore): Promise<number> {
  try {
    const candidates = detectReissuedCardPair(
      await store.getRecentTransactions(90),
      await store.getRejectedPairs(),
    );
    return (await applyReissuedCardPair(candidates, store)).queued;
  } catch {
    return 0;
  }
}

/**
 * The post-import pipeline: reconciliation (re-issued card pairs, then P1–P3),
 * then recurring detection, then the AI categorization step, then
 * `sync_complete`. Extracted from `syncAllBanks`
 * so the ordering and the failure isolation are exercisable through store fakes.
 *
 * The re-issued card pair step, recurring detection and the AI step are each
 * wrapped so a failure in any of them is non-fatal — the pipeline always reaches
 * `sync_complete`. Detection surfaces on
 * /subscriptions, not the stream; the AI step yields its own summary event.
 */
export async function* runPostImportPipeline(deps: PostImportDeps): AsyncGenerator<PostSyncEvent> {
  const store = deps.reconciliationStore;

  // Re-issued card pairs first, so a pair whose rows land in one sync is
  // queued before P1 claims them as details (the detector can still take a
  // detail P1 claimed on an earlier sync). Until confirmed, neither row is in
  // P1's sum; confirming frees the kept row for the next sync's P1.
  const reissuedQueued = await queueReissuedCardPairs(store);

  // P1: credit-card settlement lump detection — re-fetch so the queued pair's rows are skipped
  const recentTxns = await store.getRecentTransactions(90);
  const p1Candidates = detectP1Settlement(recentTxns, await store.getRejectedPairs());
  const p1Result = await applyReconciliation(p1Candidates, store);

  // P2: 1:1 mirror detection — re-fetch so P1's updates are visible
  const recentTxnsAfterP1 = await store.getRecentTransactions(90);
  const p2Candidates = detectP2Mirror(recentTxnsAfterP1, await store.getRejectedPairs());
  const p2Result = await applyP2Mirror(p2Candidates, store);

  // P3: inter-account transfer detection — re-fetch so P2's updates are visible
  const recentTxnsAfterP2 = await store.getRecentTransactions(90);
  const p3Candidates = detectP3InterAccount(recentTxnsAfterP2, await store.getRejectedPairs());
  const p3Result = await applyP3InterAccount(p3Candidates, store);

  yield {
    type: "reconciliation_summary",
    autoApplied: p1Result.autoApplied + p2Result.autoApplied + p3Result.autoApplied,
    queued: reissuedQueued + p1Result.queued + p2Result.queued + p3Result.queued,
  };

  // Recurring detection runs after reconciliation so category-flipped
  // transactions are already settled.
  try {
    await deps.runRecurring();
  } catch {
    // Non-fatal — sync completes regardless.
  }

  // AI step is the FINAL stage: it runs over rows still NULL after reconciliation
  // (and its guard-routing depends on P3 having already paired what it could).
  try {
    yield* deps.runAiStep(deps.ai);
  } catch {
    // Non-fatal — sync completes regardless.
  }

  yield { type: "sync_complete", summary: deps.importSummary };
}
