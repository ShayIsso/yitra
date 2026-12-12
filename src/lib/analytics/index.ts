import { db } from "@/db";
import {
  transactions,
  categories,
  bankAccounts,
  bankCredentials,
  type reconciliationRoleEnum,
} from "@/db/schema";
import { eq, and, gte, lte, gt, inArray, desc } from "drizzle-orm";
import { monthDateRange } from "./month-window";
import {
  extractMerchant,
  canonicalizeMerchant,
  matchesTransferDescriptor,
} from "@/lib/transaction-matching";
import { bankKindOf } from "@/lib/bank-registry";
import { israelCalendarDay, type SyncDay } from "@/lib/calendar";
import type { Cadence } from "@/lib/recurring-detection";
import {
  monthPosition,
  previousMonth,
  type InsightMonth,
  type InsightFacts,
  type BudgetFact,
  type RecurringChargeFact,
  type CardDebitFact,
  type CategoryChangeFact,
  type RecapFact,
} from "./insights";

import { toAgorot } from "./agorot";
import { countedThroughToday, monthToDateWindow } from "./month-to-date";
import {
  reversalCredits,
  reversalMargin,
  reversedPostingIds,
  type ReversalRow,
} from "./reversed-posting";

export { monthDateRange, monthIndex, monthAtIndex } from "./month-window";
export { toAgorot } from "./agorot";
export * from "./insights";
export * from "./month-metrics";
export * from "./month-to-date";
export * from "./history-coverage";
export * from "./reversed-posting";

export type AnalyticsTransaction = {
  chargedAmount: number;
  categoryType: "income" | "expense" | "investment" | "transfer" | "ignore" | null;
  /**
   * Only per-category and per-merchant figures read this (see
   * {@link excludeSettlementLumps}); month totals ignore it. The reads that feed
   * those figures must carry it (`toTransactionWithCategory` and the merchant
   * read require it); absent means unflagged.
   */
  reconciliationRole?: ReconciliationRole | null;
};

export type ReconciliationRole = (typeof reconciliationRoleEnum.enumValues)[number];

/**
 * The card-settlement lump (CONTEXT.md "settlement charge") is excluded from
 * every per-category and per-merchant figure — breakdowns, budget gauges,
 * month-close verdicts, top merchants and insights — only when it is known to
 * be one: typed `transfer` (already outside expense spend) or flagged
 * `settlement_lump` by reconciliation (queued or confirmed) while it still
 * carries an expense category. Never by description shape alone: P1's shape
 * predicate is safe only paired with matching card totals; on its own it
 * matches direct debits, card-brand words and any standalone 4-digit run, and
 * would drop real expenses. Month totals stay type-driven.
 */
export function excludeSettlementLumps<
  T extends { reconciliationRole?: ReconciliationRole | null },
>(rows: readonly T[]): T[] {
  return rows.filter((r) => r.reconciliationRole !== "settlement_lump");
}

export type TransactionWithCategory = AnalyticsTransaction & {
  categoryId: string | null;
  categoryName: string;
  categoryColor: string;
  categoryIcon: string;
};

export type MonthlySummary = {
  income: number;
  expenses: number;
  netSavings: number;
  savingsRate: number;
  investmentTotal: number;
};

export type CategorySpending = {
  categoryId: string;
  categoryName: string;
  amount: number;
  color: string;
  icon: string;
};

/**
 * A top-level entry in the group-first spending breakdown (ADR-0011 §4, the
 * aggregation lens). Either a group — `children` holds its leaves' spending for
 * drill-down and `amount` is defined as their sum — or a root leaf, where
 * `children` is empty and `amount` is the leaf's own spend. The lens never
 * changes a total: the sum of every node's `amount` equals the sum of the flat
 * leaf breakdown it was rolled up from.
 */
export type CategorySpendingNode = CategorySpending & {
  children: CategorySpending[];
};

/** Minimal category metadata the roll-up reads for structure and group display. */
export type RollupCategory = {
  id: string;
  name: string;
  color: string;
  icon: string;
  parentId: string | null;
};

export type AccountBalance = {
  id: string;
  accountNumber: string;
  balance: number | null;
  bankType: string;
  displayName: string;
  /**
   * Only set for accounts at a card-issuing institution: the window date
   * carrying the largest absolute next-debit charge. Null when there is no
   * upcoming debit to estimate. Always null/absent for an account at a bank
   * institution (scraper-truth balance).
   */
  nextDebitDate?: string | null;
  /**
   * Only set for a card account: among the debit dates that have passed while
   * the data does not cover them (CONTEXT.md "data day"), the one with the
   * largest summed charge, from completed rows only. It stays until a sync
   * covers the date. Independent of `balance`/`nextDebitDate`, which keep
   * describing the bill still to come.
   */
  chargedDebit?: ChargedDebit | null;
};

/** A card bill already charged to the bank account that no sync has reached yet. */
export type ChargedDebit = {
  /** YYYY-MM-DD: the debit date. */
  date: string;
  /** Positive: the amount the bill took. */
  amount: number;
};

/** Input row for {@link computeNextDebitEstimate} — status is deliberately not part of this shape. */
export type NextDebitTransaction = {
  /** YYYY-MM-DD, as returned by Drizzle for a `date` column. */
  processedDate: string;
  chargedAmount: number;
};

/**
 * A card row as the balances read selects it. `status` matters only to
 * {@link computeChargedDebit}: a pending row's `processedDate` is its purchase
 * date, not a debit date, so only a completed row can evidence a bill.
 */
export type CardDebitRow = NextDebitTransaction & { status?: "completed" | "pending" };

export type NextDebitEstimate = {
  estimate: number;
  nextDebitDate: string | null;
};

export type RecentTransaction = {
  id: string;
  date: string;
  description: string;
  customDescription: string | null;
  chargedAmount: number;
  chargedCurrency: string | null;
  categoryId: string | null;
  categoryName: string | null;
  categoryType: "income" | "expense" | "investment" | "transfer" | "ignore" | null;
  categoryColor: string | null;
};

// ---------------------------------------------------------------------------
// Pure computation functions
// ---------------------------------------------------------------------------

/**
 * The one owner of the outflow sign convention (CONTEXT.md "net outflow"): a
 * signed `chargedAmount` becomes its contribution to spend or investment. An
 * outflow (negative) adds, an inflow — refund, returned check, reversal, money
 * back from an investment account — subtracts. Every expense/investment
 * aggregation goes through here; `Math.abs` would count an inflow as more
 * spend (#304).
 */
export function outflowContribution(chargedAmount: number): number {
  return -chargedAmount;
}

/**
 * Net outflow per key with the spend floor applied at the key's grain
 * (CONTEXT.md "spend floor"): rows sharing a key are netted first, then a key
 * netting to ≤ 0 is dropped, so a refund-only category or merchant shows no
 * spend instead of negative spend. `keyOf` returns null to skip a row.
 */
function netOutflowsByKey<T extends { chargedAmount: number }, K>(
  rows: readonly T[],
  keyOf: (row: T) => K | null,
): Map<K, number> {
  const net = new Map<K, number>();
  for (const row of rows) {
    const key = keyOf(row);
    if (key === null) continue;
    net.set(key, (net.get(key) ?? 0) + outflowContribution(row.chargedAmount));
  }
  for (const [key, amount] of net) {
    const rounded = toAgorot(amount);
    if (rounded <= 0) net.delete(key);
    else net.set(key, rounded);
  }
  return net;
}

/**
 * Per-category expense spend under the spend floor — the one leaf-grain read
 * the Dashboard breakdown, budget gauges and month-close all share, so they
 * cannot disagree on a category's figure. Uncategorized and non-expense rows
 * and flagged settlement lumps ({@link excludeSettlementLumps}) drop out; a
 * category netting to ≤ 0 is absent.
 */
export function computeCategoryNetSpend(
  transactions: readonly (AnalyticsTransaction & { categoryId: string | null })[],
): Map<string, number> {
  return netOutflowsByKey(excludeSettlementLumps(transactions), (t) =>
    t.categoryType === "expense" && t.categoryId ? t.categoryId : null,
  );
}

function sumOutflows(
  rows: readonly AnalyticsTransaction[],
  type: Extract<NonNullable<AnalyticsTransaction["categoryType"]>, "expense" | "investment">,
) {
  return toAgorot(
    rows
      .filter((t) => t.categoryType === type)
      .reduce((sum, t) => sum + outflowContribution(t.chargedAmount), 0),
  );
}

/**
 * Month totals are true nets, never floored (CONTEXT.md "net outflow"): a
 * refund lowers `expenses` even when its category floors to zero, and
 * `investmentTotal` is net deployment — negative in a net-withdrawal month.
 */
export function computeMonthlySummary(transactions: AnalyticsTransaction[]): MonthlySummary {
  const income = transactions
    .filter((t) => t.categoryType === "income")
    .reduce((sum, t) => sum + t.chargedAmount, 0);

  const expenses = sumOutflows(transactions, "expense");
  const investmentTotal = sumOutflows(transactions, "investment");

  const netSavings = income - expenses;
  const savingsRate = income > 0 ? (netSavings / income) * 100 : 0;

  return {
    income,
    expenses,
    netSavings,
    savingsRate,
    investmentTotal,
  };
}

/** Expense leaves under the spend floor: a category netting to ≤ 0 is absent. */
export function computeSpendingByCategory(
  transactions: TransactionWithCategory[],
): CategorySpending[] {
  const metaOf = new Map<string, TransactionWithCategory>();
  for (const t of transactions) {
    if (t.categoryId && !metaOf.has(t.categoryId)) metaOf.set(t.categoryId, t);
  }

  return Array.from(computeCategoryNetSpend(transactions), ([categoryId, amount]) => {
    const t = metaOf.get(categoryId)!;
    return {
      categoryId,
      categoryName: t.categoryName,
      amount,
      color: t.categoryColor,
      icon: t.categoryIcon,
    };
  }).sort((a, b) => b.amount - a.amount);
}

export type MerchantTransaction = {
  description: string;
  chargedAmount: number;
  categoryType: AnalyticsTransaction["categoryType"];
  reconciliationRole?: ReconciliationRole | null;
};

export type TopMerchant = {
  merchant: string;
  amount: number;
};

const DEFAULT_TOP_MERCHANTS_LIMIT = 5;

/**
 * Whole-token match for the "משיכת שיק" (check-withdrawal) descriptor family,
 * which the bank suffixes with a cheque serial ("משיכת שיק:<serial>") — a
 * teller-window cash withdrawal against a cheque, not a place money was
 * spent. It's the same *class* of noise as the
 * `card_settlement` transfer-descriptor filtered below (a bank mechanism, not
 * a merchant), but it isn't transfer-shaped — no counterparty account, no
 * settlement cycle — so it can't be added to `matchesTransferDescriptor`
 * without inventing a new `TransferDescriptorKind`, which reconciliation and
 * the kind-scoped AI guard (#145) also consume and could misread as a real
 * transfer signal. The exclusion instead lives here, scoped to this one
 * presentation aggregate, and never touches category assignment or totals.
 *
 * Matching is whole-token, not substring, for the same reason
 * `canonicalizeMerchant` is: "שיק" alone would wrongly catch unrelated
 * descriptors like a cheque-book fee ("עמלת פנקסי שיקים אישיים").
 */
function isCheckWithdrawalDescriptor(description: string): boolean {
  const tokens = description
    .normalize("NFC")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  return tokens.some((token, i) => token === "משיכת" && tokens[i + 1] === "שיק");
}

/**
 * Ranks the month's real spending merchants, top-N descending by net spend
 * under the spend floor (CONTEXT.md "spend floor": a merchant's refunds offset
 * its purchases, and one netting to ≤ 0 never ranks).
 * Expense-only (income/investment/transfer/ignore/uncategorized rows never
 * rank), grouped by canonicalized merchant (transaction-matching's
 * `extractMerchant` + `canonicalizeMerchant`, so brand variants like
 * "רכישה בנטפליקס" and "NETFLIX.COM" collapse into one entry).
 *
 * The `card_settlement` transfer-descriptor (מקס/כ.א.ל bill lump, CONTEXT.md
 * "The Paradox") is excluded by description shape in addition to the
 * expense-only filter — a settlement lump that hasn't yet been reconciled to
 * `transfer` must still never masquerade as a top merchant. Same for a
 * check-withdrawal descriptor (`isCheckWithdrawalDescriptor`) — a bank
 * mechanism, not a merchant, but outside `matchesTransferDescriptor`'s kinds.
 * A row flagged as the lump ({@link excludeSettlementLumps}) never ranks either.
 */
export function computeTopMerchants(
  transactions: MerchantTransaction[],
  limit: number = DEFAULT_TOP_MERCHANTS_LIMIT,
): TopMerchant[] {
  const totals = netOutflowsByKey(excludeSettlementLumps(transactions), (t) => {
    if (t.categoryType !== "expense") return null;
    if (matchesTransferDescriptor(t.description, ["card_settlement"])) return null;
    if (isCheckWithdrawalDescriptor(t.description)) return null;
    return canonicalizeMerchant(extractMerchant(t.description)) || null;
  });

  return Array.from(totals.entries())
    .map(([merchant, amount]) => ({ merchant, amount }))
    .sort((a, b) => b.amount - a.amount)
    .slice(0, limit);
}

/**
 * Rolls the flat leaf breakdown up into a group-first view (ADR-0011 §4). Every
 * leaf in `spending` lands under its group (when its `parentId` names a known
 * group) or stays at the top level as a root leaf, so the rolled-up total is
 * byte-identical to the flat one — grouping is a lens, never a re-computation.
 * A group appears only when at least one of its leaves has spending; its amount
 * is the sum of those leaves. Top level and each group's children are sorted by
 * amount, descending.
 */
export function rollUpSpendingByGroup(
  spending: CategorySpending[],
  categories: RollupCategory[],
): CategorySpendingNode[] {
  const categoryById = new Map(categories.map((c) => [c.id, c]));
  const groups = new Map<string, { meta: RollupCategory; children: CategorySpending[] }>();
  const rootLeaves: CategorySpending[] = [];

  for (const leaf of spending) {
    const category = categoryById.get(leaf.categoryId);
    const parent = category?.parentId != null ? categoryById.get(category.parentId) : undefined;
    if (parent) {
      const entry = groups.get(parent.id) ?? { meta: parent, children: [] };
      entry.children.push(leaf);
      groups.set(parent.id, entry);
    } else {
      rootLeaves.push(leaf);
    }
  }

  const nodes: CategorySpendingNode[] = rootLeaves.map((leaf) => ({ ...leaf, children: [] }));

  for (const { meta, children } of groups.values()) {
    const sortedChildren = [...children].sort((a, b) => b.amount - a.amount);
    nodes.push({
      categoryId: meta.id,
      categoryName: meta.name,
      amount: sortedChildren.reduce((sum, c) => sum + c.amount, 0),
      color: meta.color,
      icon: meta.icon,
      children: sortedChildren,
    });
  }

  return nodes.sort((a, b) => b.amount - a.amount);
}

const NEXT_DEBIT_WINDOW_DAYS = 31;

/**
 * Julian Day Number for a Gregorian calendar date (Fliegel & Van Flandern).
 * Pure integer arithmetic — deliberately avoids the `Date` object so date
 * math stays fully deterministic and independent of timezone/DST quirks.
 */
function toJulianDayNumber(year: number, month: number, day: number): number {
  const a = Math.floor((14 - month) / 12);
  const y = year + 4800 - a;
  const m = month + 12 * a - 3;
  return (
    day +
    Math.floor((153 * m + 2) / 5) +
    365 * y +
    Math.floor(y / 4) -
    Math.floor(y / 100) +
    Math.floor(y / 400) -
    32045
  );
}

/** Inverse of {@link toJulianDayNumber}. */
function fromJulianDayNumber(jdn: number): { year: number; month: number; day: number } {
  const a = jdn + 32044;
  const b = Math.floor((4 * a + 3) / 146097);
  const c = a - Math.floor((146097 * b) / 4);
  const d = Math.floor((4 * c + 3) / 1461);
  const e = c - Math.floor((1461 * d) / 4);
  const m = Math.floor((5 * e + 2) / 153);
  const day = e - Math.floor((153 * m + 2) / 5) + 1;
  const month = m + 3 - 12 * Math.floor(m / 10);
  const year = 100 * b + d - 4800 + Math.floor(m / 10);
  return { year, month, day };
}

/** Adds `days` to a YYYY-MM-DD ISO date string, returning a YYYY-MM-DD string. */
function addDaysToIsoDate(isoDate: string, days: number): string {
  const [year, month, day] = isoDate.split("-").map(Number);
  const {
    year: y,
    month: m,
    day: d,
  } = fromJulianDayNumber(toJulianDayNumber(year, month, day) + days);
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/**
 * Estimates the upcoming credit-card debit (החיוב הקרוב) from already-stored
 * transactions, for card-kind institutions whose scraper does not reliably
 * report account balance. See issue #40 / grilling session #102 for the semantics
 * decision.
 *
 * Window: `today < processedDate <= today + 31 days` — exclusive today,
 * inclusive at +31 days. Status is intentionally ignored: the date predicate
 * alone decides. A stale past-dated pending row falls out on the date check
 * alone; a future-dated pending or completed row both count. Installments
 * need no special casing — each payment is its own row with its own
 * processedDate, so the window naturally catches only the next payment.
 *
 * The hint date is the in-window date whose *summed* chargedAmount has the
 * largest absolute value — not the date with the most transactions or the
 * earliest date — so a small off-cycle straggler can't outrank the main
 * billing cycle date. Ties fall to the earlier date (arbitrary tie-break;
 * unspecified by the issue).
 *
 * Pure function: `today` (YYYY-MM-DD) is passed in and this function never
 * calls `new Date()` — all date arithmetic is done via Julian Day Number
 * conversion, so results are fully deterministic for tests.
 */
export function computeNextDebitEstimate(
  transactions: NextDebitTransaction[],
  today: string,
): NextDebitEstimate {
  const windowEnd = addDaysToIsoDate(today, NEXT_DEBIT_WINDOW_DAYS);

  const inWindow = transactions.filter(
    (t) => t.processedDate > today && t.processedDate <= windowEnd,
  );

  if (inWindow.length === 0) {
    return { estimate: 0, nextDebitDate: null };
  }

  const estimate = inWindow.reduce((sum, t) => sum + t.chargedAmount, 0);

  const sumsByDate = new Map<string, number>();
  for (const t of inWindow) {
    sumsByDate.set(t.processedDate, (sumsByDate.get(t.processedDate) ?? 0) + t.chargedAmount);
  }

  let nextDebitDate: string | null = null;
  let largestAbsSum = -1;
  for (const date of Array.from(sumsByDate.keys()).sort()) {
    const absSum = Math.abs(sumsByDate.get(date) as number);
    if (absSum > largestAbsSum) {
      largestAbsSum = absSum;
      nextDebitDate = date;
    }
  }

  return { estimate, nextDebitDate };
}

/**
 * The card bill that left the bank account after the data's day and that no
 * sync has seen leave: among the dates `syncDay < date <= today`, the debit
 * date with the largest summed charge (the same pick as the upcoming hint
 * date), counting only dates that charge money. `syncDay` is the data day, an
 * input because `@/lib/analytics` never imports `@/lib/budgets`; with none, no
 * data covers anything and no bill is claimed.
 */
export function computeChargedDebit(
  transactions: CardDebitRow[],
  today: string,
  syncDay: string | null,
): ChargedDebit | null {
  if (syncDay === null) return null;
  const sumsByDate = new Map<string, number>();
  for (const t of transactions) {
    if (t.status === "completed" && t.processedDate > syncDay && t.processedDate <= today) {
      sumsByDate.set(t.processedDate, (sumsByDate.get(t.processedDate) ?? 0) + t.chargedAmount);
    }
  }
  let charged: ChargedDebit | null = null;
  for (const date of Array.from(sumsByDate.keys()).sort()) {
    const sum = sumsByDate.get(date) as number;
    if (sum < 0 && (charged === null || -sum > charged.amount)) charged = { date, amount: -sum };
  }
  return charged;
}

/**
 * Coalesces one joined transaction row (the analytics month/range select shape)
 * to {@link TransactionWithCategory}. Single owner of the null defaults so the
 * month read and the reports range read can never drift — the "reports windows
 * can't diverge" invariant (issue #168 / #170) is enforced here structurally,
 * not by two hand-copied mappers agreeing by convention.
 */
export function toTransactionWithCategory(row: {
  chargedAmount: string | number;
  categoryType: AnalyticsTransaction["categoryType"];
  categoryId: string | null;
  categoryName: string | null;
  categoryColor: string | null;
  categoryIcon: string | null;
  reconciliationRole: ReconciliationRole | null;
}): TransactionWithCategory {
  return {
    chargedAmount: Number(row.chargedAmount),
    categoryType: row.categoryType ?? null,
    categoryId: row.categoryId ?? null,
    categoryName: row.categoryName ?? "",
    categoryColor: row.categoryColor ?? "#888888",
    categoryIcon: row.categoryIcon ?? "MoreHorizontal",
    reconciliationRole: row.reconciliationRole,
  };
}

// ---------------------------------------------------------------------------
// Insights aggregate (pure): read results → InsightFacts
// ---------------------------------------------------------------------------

/** One month row as the insights aggregate reads it ({@link getMonthTransactionDetails}). */
export type InsightTransactionRow = {
  id: string;
  /** YYYY-MM-DD. */
  date: string;
  description: string;
  customDescription: string | null;
  chargedAmount: number;
  categoryId: string | null;
  categoryType: AnalyticsTransaction["categoryType"];
  reconciliationRole: ReconciliationRole | null;
};

/** A recurring-evidence row as the pairing reads it. */
export type PairingEvidenceRow = ReversalRow & { reconciliationRole: ReconciliationRole | null };

/**
 * The rows before the month starting `monthStart` that pair with its own: the
 * evidence before it and the month before that the reader already holds, one
 * row per id, without the flagged lumps the insights never pair. A month older
 * than the evidence window still pairs with its month before, as it always did.
 */
function pairingRowsBefore(
  monthStart: string,
  evidence: readonly PairingEvidenceRow[],
  held: readonly InsightTransactionRow[],
): ReversalRow[] {
  const byId = new Map<string, PairingEvidenceRow>();
  for (const r of evidence) if (r.date < monthStart) byId.set(r.id, r);
  for (const r of held) byId.set(r.id, r);
  return excludeSettlementLumps([...byId.values()]);
}

export type InsightSources = {
  month: InsightMonth;
  /** YYYY-MM-DD. */
  today: string;
  /**
   * The oldest successful sync's day (`getOldestSuccessfulSyncDay`): the
   * month-over-month comparison stops at the month's data day.
   */
  syncDay: SyncDay | null;
  /**
   * The month is a running month with nothing of it synced, as the month
   * outlook reads it (`isUnsyncedReach`): the caller holds that read, so
   * insight selection never derives it again.
   */
  unsynced?: boolean;
  /** Rows of `month`, of the month before it, and of the month before that. */
  rows: {
    month: InsightTransactionRow[];
    previous: InsightTransactionRow[];
    beforePrevious: InsightTransactionRow[];
  };
  /**
   * Rows dated in `reversalMargin(month)`: they only tell which of the
   * month's own postings were reversed, and count in no figure.
   */
  reversalMarginRows: InsightTransactionRow[];
  /**
   * The recurring evidence the caller already read (`readDetectionEvidence`).
   * Its rows dated before a judged month only pair, with the month before it,
   * so a chain of refunds reaching back past that month reads as the due rule
   * reads it (CONTEXT.md "reversed posting", #412). No figure reads them.
   */
  reversalEvidence: readonly PairingEvidenceRow[];
  categories: RollupCategory[];
  balances: AccountBalance[];
  attention: InsightFacts["attention"];
  budgets: Omit<BudgetFact, "categoryName">[];
  /** The live series as of today, whatever this month holds for them: the recap's recurring figure. */
  liveRecurring: { cadence: Cadence; amount: number }[];
  /** The budgets module's "due this month" group, as its rule judged it. */
  recurringDue: {
    charges: (Omit<RecurringChargeFact, "name"> & {
      merchant: string;
      displayName: string | null;
    })[];
    total: number;
  };
  expenseTarget: number | null;
};

/** Only a debit still ahead is upcoming: a passed bill is the accounts section's, not this fact's. */
function cardDebitsFrom(balances: readonly AccountBalance[], today: string): CardDebitFact[] {
  return balances.flatMap((a) =>
    a.nextDebitDate && a.nextDebitDate > today && a.balance !== null && a.balance < 0
      ? [{ accountId: a.id, displayName: a.displayName, amount: -a.balance, date: a.nextDebitDate }]
      : [],
  );
}

/**
 * Group-first spend under the spend floor for any rows (groups with their
 * floored leaves, root leaves alongside), named from `categories`. Flagged
 * settlement lumps drop out through {@link computeCategoryNetSpend}.
 */
export function rollUpCategorySpend(
  rows: readonly (AnalyticsTransaction & { categoryId: string | null })[],
  categories: readonly RollupCategory[],
): CategorySpendingNode[] {
  const categoryById = new Map(categories.map((c) => [c.id, c]));
  const leaves = Array.from(computeCategoryNetSpend(rows)).flatMap(([categoryId, amount]) => {
    const c = categoryById.get(categoryId);
    return c ? [{ categoryId, categoryName: c.name, amount, color: c.color, icon: c.icon }] : [];
  });
  return rollUpSpendingByGroup(leaves, [...categories]);
}

/**
 * Category spend of a month and of the month before over one window
 * ({@link monthToDateWindow}): the comparison the insights and the home
 * trends both draw their month-over-month category figures from.
 */
export function windowCategorySpend<R extends AnalyticsTransaction & { categoryId: string | null }>(
  window: { month: readonly R[]; previous: readonly R[] },
  categories: readonly RollupCategory[],
): { month: CategorySpendingNode[]; previous: CategorySpendingNode[] } {
  return {
    month: rollUpCategorySpend(window.month, categories),
    previous: rollUpCategorySpend(window.previous, categories),
  };
}

function compareTopLevel(
  current: CategorySpendingNode[],
  previous: CategorySpendingNode[],
): CategoryChangeFact[] {
  const changes = new Map<string, CategoryChangeFact>();
  const entry = (n: CategorySpendingNode): CategoryChangeFact =>
    changes.get(n.categoryId) ?? {
      categoryId: n.categoryId,
      name: n.categoryName,
      color: n.color,
      icon: n.icon,
      amount: 0,
      previous: 0,
    };
  for (const n of current) changes.set(n.categoryId, { ...entry(n), amount: n.amount });
  for (const n of previous) changes.set(n.categoryId, { ...entry(n), previous: n.amount });
  return [...changes.values()].sort((a, b) => b.amount - a.amount || b.previous - a.previous);
}

/** The single expense charge with the largest outflow, or null when none spent. */
function largestExpenseRow(rows: readonly InsightTransactionRow[]): InsightTransactionRow | null {
  let largest: { row: InsightTransactionRow; outflow: number } | null = null;
  for (const row of rows) {
    const outflow = outflowContribution(row.chargedAmount);
    if (row.categoryType !== "expense" || outflow <= 0) continue;
    if (!largest || outflow > largest.outflow) largest = { row, outflow };
  }
  return largest?.row ?? null;
}

function biggestChangeOf(
  current: CategorySpendingNode[],
  previous: CategorySpendingNode[],
): RecapFact["biggestChange"] {
  if (previous.length === 0) return null;
  let biggest: { fact: CategoryChangeFact; delta: number } | null = null;
  for (const fact of compareTopLevel(current, previous)) {
    const delta = toAgorot(Math.abs(fact.amount - fact.previous));
    if (delta > 0 && (!biggest || delta > biggest.delta)) biggest = { fact, delta };
  }
  if (!biggest) return null;
  const { categoryId, name, amount, previous: before } = biggest.fact;
  return { categoryId, name, amount, previous: before };
}

/**
 * A reversed posting never happened, so it and the credit that reversed it
 * both leave the per-day figures: leaving out only the charge would understate
 * the reversal's own day. A pair can cross either end of the month, so
 * `boundaryRows`, the month before and the days just after it, only mark
 * reversals and never add to a day.
 */
function mostExpensiveDayOf(
  rows: readonly InsightTransactionRow[],
  boundaryRows: readonly ReversalRow[],
): RecapFact["mostExpensiveDay"] {
  const reversals = reversalCredits([...rows, ...boundaryRows]);
  const paired = new Set([...reversals.keys(), ...reversals.values()]);
  const standing = rows.filter((r) => !paired.has(r.id));
  const byDay = netOutflowsByKey(standing, (r) => (r.categoryType === "expense" ? r.date : null));
  let peak: [string, number] | null = null;
  for (const [date, amount] of byDay) if (!peak || amount > peak[1]) peak = [date, amount];
  if (!peak) return null;
  const [date, amount] = peak;
  const top = largestExpenseRow(standing.filter((r) => r.date === date));
  return { date, amount, topDescription: top ? (top.customDescription ?? top.description) : null };
}

/**
 * The recap of one whole month against the month before it. Absent when the
 * month has no income or expense to tell a story about.
 */
function recapFact(
  month: InsightMonth,
  allRows: readonly InsightTransactionRow[],
  comparisonRows: readonly InsightTransactionRow[],
  marginRows: readonly InsightTransactionRow[],
  sources: InsightSources,
): RecapFact | null {
  if (!allRows.some((r) => r.categoryType === "income" || r.categoryType === "expense"))
    return null;
  const summary = computeMonthlySummary([...allRows]);
  // Category spend filters lumps itself; the row-level day and biggest-expense
  // reads below need the rows filtered here.
  const rows = excludeSettlementLumps(allRows);
  // Every row before the month pairs, not only the days a credit early in it
  // can reach: which debit a credit there took depends on the credits before
  // it (#412).
  const earlier = pairingRowsBefore(
    monthDateRange(month.year, month.month).from,
    sources.reversalEvidence,
    comparisonRows,
  );
  const nodes = rollUpCategorySpend(rows, sources.categories);
  const byCategoryTotal = nodes.reduce((sum, n) => sum + n.amount, 0);
  const top = nodes[0];
  const monthly = sources.liveRecurring.filter((c) => c.cadence === "monthly");
  const target = sources.expenseTarget;
  return {
    month,
    income: toAgorot(summary.income),
    expenses: summary.expenses,
    netSavings: toAgorot(summary.netSavings),
    savingsRate: summary.income > 0 ? summary.savingsRate : null,
    topCategory: top
      ? {
          categoryId: top.categoryId,
          name: top.categoryName,
          color: top.color,
          amount: top.amount,
          share: top.amount / byCategoryTotal,
        }
      : null,
    biggestChange: biggestChangeOf(nodes, rollUpCategorySpend(comparisonRows, sources.categories)),
    mostExpensiveDay: mostExpensiveDayOf(rows, [...earlier, ...marginRows]),
    recurring: {
      count: monthly.length,
      monthlyTotal: toAgorot(monthly.reduce((sum, c) => sum + c.amount, 0)),
    },
    verdict:
      target === null
        ? null
        : {
            target,
            over: summary.expenses > target,
            by: toAgorot(Math.abs(summary.expenses - target)),
          },
  };
}

/**
 * Reduces the insights aggregate's reads to the compact {@link InsightFacts}
 * that {@link selectInsights} chooses from. For the current month the
 * category comparison is month-to-date — this month through its data day
 * against last month through the same day ({@link monthToDateWindow}) — and
 * rows dated after today are not spent yet.
 */
export function buildInsightFacts(sources: InsightSources): InsightFacts {
  const { month, today, categories } = sources;
  const categoryById = new Map(categories.map((c) => [c.id, c]));
  const position = monthPosition(month, today);
  const started = position.phase !== "not-started";
  const window = monthToDateWindow(month, today, sources.rows, sources.syncDay);
  // The month's own rows, a row after the data day included: only the
  // category comparison stops at the data day. Lumps are filtered here for
  // the row-level biggest-expense read; category spend drops them on its
  // own. A reversed posting never happened, so it is
  // never the month's biggest expense, even when the reversal lands in the
  // next month's first days; a margin row dated after today is not in yet. The
  // rows before the month pair too: a credit early in the month can take back
  // its own merchant's debit there (#412).
  const charges = excludeSettlementLumps(countedThroughToday(month, today, sources.rows.month));
  const margins = excludeSettlementLumps(sources.reversalMarginRows).filter((r) => r.date <= today);
  const earlier = pairingRowsBefore(
    monthDateRange(month.year, month.month).from,
    sources.reversalEvidence,
    sources.rows.previous,
  );
  const reversed = reversedPostingIds([...earlier, ...charges, ...margins]);
  const biggest = largestExpenseRow(charges.filter((r) => !reversed.has(r.id)));
  const spend = windowCategorySpend(window ?? { month: [], previous: [] }, categories);

  // A month still running has no story yet, so the recap tells last month's,
  // whose reversal margin is this month's first days, through today.
  const lastMonth = previousMonth(month);
  const lastMonthMargin = reversalMargin(lastMonth);
  const recap = !started
    ? null
    : position.phase === "current"
      ? recapFact(
          lastMonth,
          sources.rows.previous,
          sources.rows.beforePrevious,
          charges.filter((r) => r.date >= lastMonthMargin.from && r.date <= lastMonthMargin.to),
          sources,
        )
      : recapFact(month, sources.rows.month, sources.rows.previous, margins, sources);

  return {
    month: sources.month,
    today: sources.today,
    ...(sources.unsynced ? { unsynced: true } : {}),
    cardDebits: cardDebitsFrom(sources.balances, sources.today),
    attention: sources.attention,
    budgets: sources.budgets.map((b) => ({
      ...b,
      categoryName: categoryById.get(b.categoryId)?.name ?? "",
    })),
    upcomingRecurring: {
      charges: sources.recurringDue.charges.map(
        ({ id, merchant, displayName, amount, date, late, cadence }) => ({
          id,
          name: displayName ?? merchant,
          amount,
          date,
          late,
          cadence,
        }),
      ),
      total: sources.recurringDue.total,
    },
    categoryChanges: compareTopLevel(spend.month, spend.previous),
    ...(window?.comparedThrough === undefined ? {} : { comparedThrough: window.comparedThrough }),
    biggestExpense: biggest && {
      transactionId: biggest.id,
      description: biggest.customDescription ?? biggest.description,
      amount: outflowContribution(biggest.chargedAmount),
      date: biggest.date,
      categoryId: biggest.categoryId,
      categoryName: (biggest.categoryId && categoryById.get(biggest.categoryId)?.name) ?? null,
    },
    recap,
  };
}

// ---------------------------------------------------------------------------
// DB-backed wrapper functions
// ---------------------------------------------------------------------------

/**
 * The month read in the `TransactionWithCategory` shape that totals and
 * breakdowns use — {@link getMonthlySummary} and the reports store's monthly
 * report — projected
 * from {@link getMonthTransactionDetails} through `toTransactionWithCategory`.
 */
export async function getMonthTransactions(
  year: number,
  month: number,
): Promise<TransactionWithCategory[]> {
  return (await getMonthTransactionDetails(year, month)).map(toTransactionWithCategory);
}

/** The category roll-up structure (ADR-0011 shape) — single owner for group-first breakdowns. */
export async function getRollupCategories(): Promise<RollupCategory[]> {
  return db
    .select({
      id: categories.id,
      name: categories.name,
      color: categories.color,
      icon: categories.icon,
      parentId: categories.parentId,
    })
    .from(categories);
}

export async function getMonthlySummary(year: number, month: number): Promise<MonthlySummary> {
  return computeMonthlySummary(await getMonthTransactions(year, month));
}

/**
 * The month read {@link getTopMerchants} aggregates over, projected from
 * {@link getMonthTransactionDetails}: the raw `description` is merchant-matching
 * input, so it is part of this shape and not of the totals shape.
 */
export async function getMonthMerchantTransactions(
  year: number,
  month: number,
): Promise<(Required<MerchantTransaction> & { date: string })[]> {
  return (await getMonthTransactionDetails(year, month)).map((r) => ({
    date: r.date,
    description: r.description,
    chargedAmount: r.chargedAmount,
    categoryType: r.categoryType,
    reconciliationRole: r.reconciliationRole,
  }));
}

/** A month row with everything any month-scoped reader projects from it. */
export type MonthTransactionDetail = InsightTransactionRow & {
  categoryName: string | null;
  categoryColor: string | null;
  categoryIcon: string | null;
};

/**
 * The single-month query (issue #168): every transaction on `transactions.date`
 * within the calendar month, with its category. {@link getMonthTransactions}
 * (totals and breakdowns), {@link getMonthMerchantTransactions} (top
 * merchants), the budgets reads and the insights aggregate all project from it,
 * so their window and join cannot diverge. The reports store's multi-month
 * range read is a separate query kept in step with this one (same window
 * bucketing, same join, same `toTransactionWithCategory` coalescing).
 */
export async function getMonthTransactionDetails(
  year: number,
  month: number,
): Promise<MonthTransactionDetail[]> {
  const { from, to } = monthDateRange(year, month);
  return getTransactionDetailsBetween(from, to);
}

/**
 * {@link getMonthTransactionDetails} over an inclusive `[from, to]` range
 * (YYYY-MM-DD on `transactions.date`): the same columns, join and coalescing,
 * so a range of whole months bucketed per month yields each month's own read.
 */
export async function getTransactionDetailsBetween(
  from: string,
  to: string,
): Promise<MonthTransactionDetail[]> {
  const rows = await db
    .select({
      id: transactions.id,
      date: transactions.date,
      description: transactions.description,
      customDescription: transactions.customDescription,
      chargedAmount: transactions.chargedAmount,
      categoryId: categories.id,
      categoryType: categories.type,
      categoryName: categories.name,
      categoryColor: categories.color,
      categoryIcon: categories.icon,
      reconciliationRole: transactions.reconciliationRole,
    })
    .from(transactions)
    .leftJoin(categories, eq(transactions.categoryId, categories.id))
    .where(and(gte(transactions.date, from), lte(transactions.date, to)));

  return rows.map((r) => ({
    ...r,
    chargedAmount: Number(r.chargedAmount),
    categoryType: r.categoryType ?? null,
  }));
}

/**
 * {@link computeTopMerchants} over the rows that count as of `today`: a running
 * month's through today, the same rows the month outlook's spent, the stat
 * tiles and the categories count (a row a card lists ahead is not spent yet),
 * a closed month whole.
 */
export function topMerchantsThroughToday(
  month: InsightMonth,
  today: string,
  rows: readonly (MerchantTransaction & { date: string })[],
  limit?: number,
): TopMerchant[] {
  return computeTopMerchants(countedThroughToday(month, today, rows), limit);
}

export async function getTopMerchants(
  year: number,
  month: number,
  today: string,
  limit?: number,
): Promise<TopMerchant[]> {
  return topMerchantsThroughToday(
    { year, month },
    today,
    await getMonthMerchantTransactions(year, month),
    limit,
  );
}

/** An account as stored, before the next-debit estimate is substituted for card accounts. */
export type ReportedAccountBalance = Omit<AccountBalance, "nextDebitDate">;

/**
 * Card issuers' scrapers don't reliably report account balance, so a card-kind
 * account displays the next-debit estimate instead. A bank, a prepaid
 * stored-value account (whose reported balance is its real remaining value) and
 * an institution of unknown kind keep their reported balance. Match `card`
 * exactly: widening this to `!== "bank"` would estimate prepaid accounts.
 * The one selector both the upcoming-charges fetch and the projection read, so
 * the two cannot disagree on which accounts are estimated.
 */
function nextDebitAccountIds(accounts: readonly ReportedAccountBalance[]): ReadonlySet<string> {
  return new Set(accounts.filter((a) => bankKindOf(a.bankType) === "card").map((a) => a.id));
}

/** `upcomingByAccount` needs entries only for card-kind accounts. */
export function projectAccountBalances(
  accounts: readonly ReportedAccountBalance[],
  upcomingByAccount: ReadonlyMap<string, CardDebitRow[]>,
  today: string,
  syncDay: string | null = null,
): AccountBalance[] {
  const estimated = nextDebitAccountIds(accounts);

  return accounts.map((account) => {
    if (estimated.has(account.id)) {
      const rows = upcomingByAccount.get(account.id) ?? [];
      const { estimate, nextDebitDate } = computeNextDebitEstimate(rows, today);
      const chargedDebit = computeChargedDebit(rows, today, syncDay);
      return {
        id: account.id,
        accountNumber: account.accountNumber,
        balance: estimate,
        bankType: account.bankType,
        displayName: account.displayName,
        nextDebitDate,
        ...(chargedDebit && { chargedDebit }),
      };
    }

    return {
      id: account.id,
      accountNumber: account.accountNumber,
      balance: account.balance,
      bankType: account.bankType,
      displayName: account.displayName,
      nextDebitDate: null,
    };
  });
}

/** `syncDay` is the data day (`getOldestSuccessfulSyncDay`), read by the caller. */
export async function getAccountBalances(
  syncDay: SyncDay | null,
  now: Date = new Date(),
): Promise<AccountBalance[]> {
  const rows = await db
    .select({
      id: bankAccounts.id,
      accountNumber: bankAccounts.accountNumber,
      balance: bankAccounts.balance,
      bankType: bankCredentials.bankType,
      displayName: bankCredentials.displayName,
    })
    .from(bankAccounts)
    .innerJoin(bankCredentials, eq(bankAccounts.credentialId, bankCredentials.id));

  const accounts: ReportedAccountBalance[] = rows.map((r) => ({
    id: r.id,
    accountNumber: r.accountNumber,
    balance: r.balance !== null ? Number(r.balance) : null,
    bankType: r.bankType,
    displayName: r.displayName,
  }));

  const cardAccountIds = [...nextDebitAccountIds(accounts)];

  // Computed once here, then threaded into the pure function — see
  // computeNextDebitEstimate's doc comment for why it never calls Date itself.
  const today = israelCalendarDay(now);
  const dataDay = syncDay?.israelDay ?? null;
  // The upcoming window needs rows after today, a charged-but-unsynced bill
  // rows after the data day.
  const readFrom = dataDay !== null && dataDay < today ? dataDay : today;

  const txByAccount = new Map<string, CardDebitRow[]>();
  if (cardAccountIds.length > 0) {
    const txRows = await db
      .select({
        bankAccountId: transactions.bankAccountId,
        processedDate: transactions.processedDate,
        chargedAmount: transactions.chargedAmount,
        status: transactions.status,
      })
      .from(transactions)
      .where(
        and(
          inArray(transactions.bankAccountId, cardAccountIds),
          gt(transactions.processedDate, readFrom),
        ),
      );

    for (const t of txRows) {
      const list = txByAccount.get(t.bankAccountId) ?? [];
      list.push({
        processedDate: t.processedDate,
        chargedAmount: Number(t.chargedAmount),
        status: t.status,
      });
      txByAccount.set(t.bankAccountId, list);
    }
  }

  return projectAccountBalances(accounts, txByAccount, today, dataDay);
}

export async function getRecentTransactions(limit: number): Promise<RecentTransaction[]> {
  const rows = await db
    .select({
      id: transactions.id,
      date: transactions.date,
      description: transactions.description,
      customDescription: transactions.customDescription,
      chargedAmount: transactions.chargedAmount,
      chargedCurrency: transactions.chargedCurrency,
      categoryId: transactions.categoryId,
      categoryName: categories.name,
      categoryType: categories.type,
      categoryColor: categories.color,
    })
    .from(transactions)
    .leftJoin(categories, eq(transactions.categoryId, categories.id))
    .orderBy(desc(transactions.date), desc(transactions.createdAt))
    .limit(limit);

  return rows.map((r) => ({
    id: r.id,
    date: r.date,
    description: r.description,
    customDescription: r.customDescription,
    chargedAmount: Number(r.chargedAmount),
    chargedCurrency: r.chargedCurrency,
    categoryId: r.categoryId,
    categoryName: r.categoryName ?? null,
    categoryType: r.categoryType ?? null,
    categoryColor: r.categoryColor ?? null,
  }));
}
