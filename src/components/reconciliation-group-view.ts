import type { CategorySource } from "@/lib/merchant-memory";
import { isOwnAccountTransfer } from "@/lib/reconciliation/own-account-transfer";
import { isReissuedCardPair } from "@/lib/reconciliation/reissued-card";

/** One transaction of a pending reconciliation group, as the inbox page hands it over. */
export type PendingMember = {
  id: string;
  bankType: string;
  accountNumber: string;
  credentialDisplayName: string;
  date: string;
  description: string;
  chargedAmount: number;
  categoryName: string | null;
  categorySource: CategorySource | null;
  reconciliationRole:
    | "settlement_lump"
    | "settlement_detail"
    | "transfer_pair"
    | "reissued_card_pair";
  /** Of a re-issued card pair, whether approving keeps this row; null for any other role. */
  reissuedCardKept: boolean | null;
};

export type PendingGroup = {
  groupId: string;
  confidence: number;
  members: PendingMember[];
};

/**
 * Which kind of match a group is, read from its members' roles — the shapes
 * the reconciliation phases write (P1 settlement, P2 transfer mirror, the
 * single-row suspected transfer of #148, and the re-issued card pair of #418).
 * Presentation only: approving or
 * rejecting goes through the same inbox operations for every kind.
 */
export type ReconciliationGroupView =
  | {
      kind: "settlement";
      title: string;
      lump: PendingMember;
      details: PendingMember[];
      detailsTotal: number;
    }
  | {
      kind: "transfer";
      title: string;
      legs: [PendingMember, PendingMember];
      /** One leg out, one in (P3): approving re-types both. A P2 mirror shares a sign. */
      ownAccount: boolean;
    }
  | { kind: "suspected-transfer"; title: string; row: PendingMember }
  | {
      kind: "reissued-card";
      title: string;
      /** The row approving keeps; the other leaves the totals. */
      kept: PendingMember;
      duplicate: PendingMember;
    }
  | { kind: "group"; title: string; count: number };

export function reconciliationGroupView(members: PendingMember[]): ReconciliationGroupView {
  const lump = members.find((m) => m.reconciliationRole === "settlement_lump");
  const details = members.filter((m) => m.reconciliationRole === "settlement_detail");
  const pairs = members.filter((m) => m.reconciliationRole === "transfer_pair");

  if (lump && details.length > 0) {
    return {
      kind: "settlement",
      title: "חיוב כרטיס אשראי",
      lump,
      details,
      detailsTotal: details.reduce((sum, d) => sum + d.chargedAmount, 0),
    };
  }
  if (pairs.length === 2) {
    return {
      kind: "transfer",
      title: "העברה בין חשבונות",
      legs: [pairs[0], pairs[1]],
      ownAccount: isOwnAccountTransfer(members),
    };
  }
  const reissued = members.filter((m) => m.reconciliationRole === "reissued_card_pair");
  const kept = reissued.find((m) => m.reissuedCardKept === true);
  const duplicate = reissued.find((m) => m.reissuedCardKept === false);
  if (members.length === 2 && kept && duplicate) {
    return { kind: "reissued-card", title: "תשלום שנרשם בשני כרטיסים", kept, duplicate };
  }
  if (pairs.length === 1 && members.length === 1) {
    return { kind: "suspected-transfer", title: "חשד להעברה בין חשבונות", row: pairs[0] };
  }
  return { kind: "group", title: "קבוצת תנועות", count: members.length };
}

/**
 * A credit is a positive amount; zero is not one. Routing, the router's write
 * and bulk approve on the server draw the same line (#303). `directionText`
 * deliberately differs: it follows the money colours, which read zero as
 * incoming.
 */
function isCredit(chargedAmount: number): boolean {
  return chargedAmount > 0;
}

/**
 * Mirrors `approveGroup` (reconciliation inbox-ops), which decides from the
 * source alone: a `user`/`memory` row keeps whatever it has, even NULL after its
 * category was deleted; any other row becomes an internal transfer and leaves
 * the totals on its side of the ledger.
 */
export function suspectedTransferConsequence(row: PendingMember): string {
  if (row.categorySource === "user" || row.categorySource === "memory") {
    return row.categoryName
      ? `התנועה כבר מסווגת כ״${row.categoryName}״. אישור ישאיר את הסיווג הזה.`
      : "התנועה סווגה בעבר באופן ידני. אישור לא ישנה את הסיווג שלה.";
  }
  const leaves = isCredit(row.chargedAmount) ? "בהכנסות" : "בהוצאות";
  return `לא נמצא צד שני להעברה. אישור יסמן את התנועה כהעברה פנימית, ולכן היא לא תיספר ${leaves}.`;
}

/**
 * Mirrors `approveGroup` for a P3 pair: both legs become internal transfers
 * whatever their category, so neither counts in income or expenses.
 */
export const OWN_ACCOUNT_TRANSFER_CONSEQUENCE =
  "אישור יסמן את שתי התנועות כהעברה פנימית, ולכן שתיהן לא ייספרו בהכנסות ובהוצאות.";

const cardEnding = (accountNumber: string) => accountNumber.slice(-4);

/** The masked card number the home accounts section shows, so the two cards read alike. */
export function maskedAccount(accountNumber: string): string {
  return `****${cardEnding(accountNumber)}`;
}

/**
 * Mirrors `approveGroup` for a re-issued card pair: the duplicate becomes an
 * internal transfer whatever its category, so the charge counts once, on the
 * kept card. The sentence names the cards by their last digits alone: a
 * masked number's asterisks reorder around it in right-to-left text.
 */
export function reissuedCardConsequence(view: { kept: PendingMember; duplicate: PendingMember }) {
  const kept = cardEnding(view.kept.accountNumber);
  const duplicate = cardEnding(view.duplicate.accountNumber);
  return `אותו תשלום נרשם פעמיים, בכרטיס ${duplicate} ובכרטיס ${kept}. אישור ישאיר אותו בכרטיס ${kept}, והרישום בכרטיס ${duplicate} יסומן כהעברה פנימית ולא ייספר בסיכומים.`;
}

/**
 * Mirrors `approveGroups`, which skips on the server an incoming suspected
 * transfer and a re-issued card pair (CONTEXT.md "re-issued card pair"): such a
 * group is approved one by one, never swept in with a selection. Reads the
 * roles as the server does, so a pair whose kept row is unknown is left out
 * too. Null when bulk approve may take the group.
 */
export function bulkExclusionText(members: PendingMember[]): string | null {
  if (isReissuedCardPair(members)) {
    return "תשלום שנרשם בשני כרטיסים מאשרים בנפרד, לא בבחירה מרובה.";
  }
  const view = reconciliationGroupView(members);
  if (view.kind === "suspected-transfer" && isCredit(view.row.chargedAmount)) {
    return "זיכוי נכנס מאשרים בנפרד, לא בבחירה מרובה.";
  }
  return null;
}

/**
 * The server's own words when it refused an approval (CONTEXT.md "re-issued
 * card pair"); any other failure keeps the card's generic line.
 */
export function approveRefusalText(result: {
  error?: string;
  keptChanged?: true;
  refused?: true;
}): string | undefined {
  return result.keptChanged || result.refused ? result.error : undefined;
}

export function isBulkApprovable(members: PendingMember[]): boolean {
  return bulkExclusionText(members) === null;
}

/** Zero reads as incoming, matching the money colours (`amountColorClass`). */
export function directionText(chargedAmount: number): string {
  return chargedAmount < 0 ? "חיוב יוצא" : "זיכוי נכנס";
}

export function confidenceText(confidence: number): string {
  return `ביטחון ${Math.round(confidence * 100)}%`;
}
