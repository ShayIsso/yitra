import { randomUUID } from "crypto";
import type { ApplyResult, ReissuedCardCandidate } from "./types";
import type { ReconciliationStore } from "./store";

/** Every pair queues for the owner; nothing is removed or re-typed automatically (#418). */
export async function applyReissuedCardPair(
  candidates: ReissuedCardCandidate[],
  store: ReconciliationStore,
): Promise<ApplyResult> {
  let queued = 0;
  for (const { sides, confidence } of candidates) {
    const taken = await store.queueReissuedCardPair({
      groupId: randomUUID(),
      txnIds: [sides[0].id, sides[1].id],
      confidence,
    });
    if (taken) queued++;
  }
  return { autoApplied: 0, queued };
}
