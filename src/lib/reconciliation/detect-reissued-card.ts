import { NO_REJECTIONS, isRejected, type RejectedPairs } from "./rejected-pairs";
import type { ReconciliationTransaction, ReissuedCardCandidate } from "./types";

// Every field matches exactly, yet the pair only ever queues: the owner
// confirms it is one charge (#418), so there is no auto-apply threshold.
const CONFIDENCE = 0.9;
const OVERLAP_PENALTY = 0.25;
const MIN_CONFIDENCE = 0.7;

/**
 * A card-bill (P1) group's detail row may be taken, queued or confirmed (owner
 * decision on #418): P1 claims every card row of a cycle, so a pair it reached
 * first would otherwise never surface. Its group keeps the rest unchanged.
 * Rows any other group holds stay where they are. The store's take checks
 * the same rule again at write time.
 */
function isFreeOrSettlementDetail(tx: ReconciliationTransaction): boolean {
  return tx.reconciliationGroupId === null || tx.reconciliationRole === "settlement_detail";
}

function isListedInstallment(tx: ReconciliationTransaction): boolean {
  return (
    isFreeOrSettlementDetail(tx) &&
    tx.status === "completed" &&
    tx.installmentNumber !== null &&
    tx.installmentTotal !== null
  );
}

function sameInstallment(a: ReconciliationTransaction, b: ReconciliationTransaction): boolean {
  return (
    a.bankAccountId !== b.bankAccountId &&
    a.bankType === b.bankType &&
    a.description === b.description &&
    a.date === b.date &&
    a.chargedAmount === b.chargedAmount &&
    a.installmentNumber === b.installmentNumber &&
    a.installmentTotal === b.installmentTotal
  );
}

/**
 * A `re-issued card pair` (CONTEXT.md): one installment listed on two card
 * numbers of one institution, because deduplication is per account. Two
 * matching rows on one account are two real charges and never pair. A row
 * that could pair with more than one other is ambiguous, so, as in P2/P3,
 * the overlap penalty drops every candidate it is in.
 */
export function detectReissuedCardPair(
  transactions: ReconciliationTransaction[],
  rejected: RejectedPairs = NO_REJECTIONS,
): ReissuedCardCandidate[] {
  const listed = transactions.filter(isListedInstallment);

  const raw: ReissuedCardCandidate[] = [];
  for (let i = 0; i < listed.length; i++) {
    for (let j = i + 1; j < listed.length; j++) {
      const [a, b] = [listed[i], listed[j]];
      if (!sameInstallment(a, b) || isRejected(rejected, a.id, b.id)) continue;
      raw.push({ kind: "reissued_card", sides: [a, b], confidence: CONFIDENCE });
    }
  }

  return raw
    .map((candidate) => {
      const ids = new Set(candidate.sides.map((s) => s.id));
      const competitors = raw.filter(
        (other) => other !== candidate && other.sides.some((s) => ids.has(s.id)),
      ).length;
      return { ...candidate, confidence: candidate.confidence - OVERLAP_PENALTY * competitors };
    })
    .filter((c) => c.confidence >= MIN_CONFIDENCE);
}
