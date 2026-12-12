import type { categoryTypeEnum, reconciliationRoleEnum } from "@/db/schema";

export type ReconciliationRole = (typeof reconciliationRoleEnum.enumValues)[number];
export type CategoryType = (typeof categoryTypeEnum.enumValues)[number];

export type ReconciliationTransaction = {
  id: string;
  bankAccountId: string;
  bankType: string;
  date: string; // YYYY-MM-DD
  chargedAmount: number;
  description: string;
  categoryId: string | null;
  reconciliationGroupId: string | null;
  /** The row's role in `reconciliationGroupId`; absent reads as none. */
  reconciliationRole?: ReconciliationRole | null;
  status: "completed" | "pending";
  installmentNumber: number | null;
  installmentTotal: number | null;
};

export type ReconciliationCandidate = {
  bankLump: ReconciliationTransaction;
  cardDetails: ReconciliationTransaction[];
  confidence: number;
};

export type P2MirrorCandidate = {
  kind: "p2_mirror";
  bankSide: ReconciliationTransaction;
  cardSide: ReconciliationTransaction;
  confidence: number;
};

export type P3InterAccountCandidate = {
  kind: "p3_inter_account";
  outgoingSide: ReconciliationTransaction;
  incomingSide: ReconciliationTransaction;
  confidence: number;
};

/** One installment listed on two card numbers of one institution (CONTEXT.md "re-issued card pair"). */
export type ReissuedCardCandidate = {
  kind: "reissued_card";
  sides: [ReconciliationTransaction, ReconciliationTransaction];
  confidence: number;
};

export type ApplyResult = {
  autoApplied: number;
  queued: number;
};
