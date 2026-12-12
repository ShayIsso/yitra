/**
 * The home sections below the trends (#321): budgets, goals, top merchants,
 * attention, upcoming charges, accounts and activity. Every figure is one the
 * server returned; the helpers here only pick, order and place it.
 */
import type {
  BudgetPace,
  BudgetVerdict,
  RecurringGroup,
  RecurringListedCharge,
  SavingsTargetStatus,
  SavingsTargetVerdict,
} from "@/lib/budgets";
import type { AccountBalance, TopMerchant } from "@/lib/analytics";
import { bankKindOf } from "@/lib/bank-registry";
import type { OnboardingPathFacts } from "@/lib/onboarding/path";
import type { SyncRunStatus } from "@/lib/sync/runs";
import { toLocalDate } from "@/components/transactions/days";
import { HEBREW_MONTHS, type YearMonth } from "@/components/reports/format";
import { verdictNeedsAttention } from "@/lib/budgets/verdict";
import { transactionsHref } from "@/lib/transactions/view-params";
import type { SectionFigures } from "../outlook-view";

/** `/api/attention-counts`: independent queue sizes. */
export type AttentionCounts = {
  uncategorized: number;
  needsReview: number;
  anomalies: number;
  reviewQueue: number;
  lateRecurring: number;
};

export type AttentionItem = {
  key: keyof AttentionCounts;
  label: string;
  href: string;
  count: number;
};

/** The upcoming section's anchor. The attention row's link is hash-only, so it keeps `?month=`. */
export const UPCOMING_SECTION_ID = "upcoming-charges";

// The subscriptions and reconciliation pages compute their whole alert and
// inbox state on every load, so landing on the page is the filter.
type AttentionDef = Omit<AttentionItem, "count" | "label"> & {
  /** Hebrew counts one in the singular, with the noun's gender, not "1" before a plural. */
  label: { one: string; many: string };
};

const ATTENTION_DEFS: readonly AttentionDef[] = [
  {
    key: "uncategorized",
    label: { one: "תנועה אחת בלי קטגוריה", many: "תנועות בלי קטגוריה" },
    href: transactionsHref({ uncategorized: true }),
  },
  {
    key: "needsReview",
    label: { one: "הצעת סיווג אחת לאישור", many: "הצעות סיווג לאישור" },
    href: transactionsHref({ needsReview: true }),
  },
  {
    key: "lateRecurring",
    label: { one: "חיוב קבוע אחד באיחור", many: "חיובים קבועים באיחור" },
    href: `#${UPCOMING_SECTION_ID}`,
  },
  {
    key: "anomalies",
    label: { one: "חריגה אחת במנויים", many: "חריגות במנויים" },
    href: "/subscriptions",
  },
  {
    key: "reviewQueue",
    label: { one: "התאמה אחת לבדיקה", many: "התאמות לבדיקה" },
    href: "/reconciliation",
  },
];

/** The queues that hold something, real counts uncapped; an empty queue needs nothing. */
export function attentionItems(counts: AttentionCounts): AttentionItem[] {
  return ATTENTION_DEFS.flatMap(({ label, ...def }) => {
    const count = counts[def.key];
    return count > 0 ? [{ ...def, label: count === 1 ? label.one : label.many, count }] : [];
  });
}

/** One `/api/recurring-upcoming` charge, as the shared "due this month" rule listed it. */
export type UpcomingCharge = RecurringListedCharge;

/**
 * `/api/recurring-upcoming`: the month outlook's due charges, then the rest of
 * the horizon, and the home calendar day (YYYY-MM-DD) they were judged on.
 */
export type UpcomingForecast = { today: string; thisMonth: RecurringGroup; later: RecurringGroup };

/** Rows the section shows across both groups before the rest fold into "more". */
export const UPCOMING_SHOWN = 5;

export type UpcomingWhen =
  /** `date` is the day the due rule expected the charge on. */
  | { kind: "late"; date: string }
  | { kind: "awaiting-category" }
  | { kind: "on"; inDays: number }
  /** The list was judged on another day than the screen's: its plain date. */
  | { kind: "date" };

const MS_PER_DAY = 86_400_000;

function dayIndex(iso: string): number {
  const date = toLocalDate(iso);
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / MS_PER_DAY;
}

/**
 * How a charge's day reads from the home calendar day. Late and awaiting a
 * category are the rule's verdicts, taken as sent (the outlook's
 * `dueCharges[]` carries the same two); only the distance is counted here.
 */
export function upcomingWhen(charge: UpcomingCharge, today: string): UpcomingWhen {
  if (charge.late) return { kind: "late", date: charge.date };
  if (charge.awaitingCategory) return { kind: "awaiting-category" };
  return { kind: "on", inDays: Math.round(dayIndex(charge.date) - dayIndex(today)) };
}

/**
 * A charge's day in words up to a week ahead (Hebrew has a dual for two days);
 * null otherwise, including a day already passed, where the date itself reads
 * better.
 */
export function relativeDayLabel(inDays: number): string | null {
  if (inDays < 0) return null;
  if (inDays === 0) return "היום";
  if (inDays === 1) return "מחר";
  if (inDays === 2) return "בעוד יומיים";
  if (inDays <= 7) return `בעוד ${inDays} ימים`;
  return null;
}

/** The link under a capped upcoming list (singular for one). */
export function moreChargesLabel(hidden: number): string {
  return hidden === 1 ? "עוד חיוב אחד" : `עוד ${hidden} חיובים`;
}

export type UpcomingRow = UpcomingCharge & { when: UpcomingWhen };

export type UpcomingGroupView = {
  key: "this-month" | "later";
  label: string;
  /** The whole group's, never just the rows shown. */
  count: number;
  total: number;
  rows: UpcomingRow[];
};

const GROUP_LABEL: Record<UpcomingGroupView["key"], string> = {
  "this-month": "עוד החודש",
  later: "בהמשך",
};

/**
 * The list describes now whatever month home shows, and "עוד החודש" is the
 * month it was judged in. Read against another selected month that would
 * name the wrong one, so the header names the group's own month (#422).
 */
function thisMonthLabel(judgedDay: string, selected: YearMonth | undefined): string {
  if (selected === undefined) return GROUP_LABEL["this-month"];
  const [year, month] = judgedDay.split("-").map(Number);
  if (selected.year === year && selected.month === month) return GROUP_LABEL["this-month"];
  return `עוד ב${HEBREW_MONTHS[month - 1]}`;
}

/**
 * The section's two groups, this month's first; a group with no charges is
 * left out. Each keeps the endpoint's order (earliest first, so late charges
 * lead) and its full count and subtotal. One cap covers both groups, filled
 * this month first but always leaving "בהמשך" a row, so no group shows a
 * heading without one; the hidden rows fold into the one "more" link.
 *
 * Days count from the forecast's own `today`, the day its late verdicts were
 * judged on, and only while `screenDay` (the home calendar day on the screen's
 * clock) is that day. On a tab left open past midnight the two differ and each
 * row shows its plain date; late stays the rule's verdict (#376). The section
 * is not re-read at midnight instead: re-reading it alone would split it from
 * the hero's קבועים and the attention count, which agree with it (#353).
 */
export function upcomingGroups(
  forecast: UpcomingForecast,
  screenDay: string,
  selectedMonth?: YearMonth,
): { groups: UpcomingGroupView[]; hidden: number } {
  const onJudgedDay = forecast.today === screenDay;
  const when = (charge: UpcomingCharge): UpcomingWhen => {
    const judged = upcomingWhen(charge, forecast.today);
    return judged.kind === "on" && !onJudgedDay ? { kind: "date" } : judged;
  };
  const laterRoom = Math.min(1, forecast.later.charges.length);
  const thisMonthShown = Math.min(forecast.thisMonth.charges.length, UPCOMING_SHOWN - laterRoom);
  const shownCount = {
    "this-month": thisMonthShown,
    later: UPCOMING_SHOWN - thisMonthShown,
  };
  let hidden = 0;
  const groups: UpcomingGroupView[] = [];
  for (const [key, group] of [
    ["this-month", forecast.thisMonth],
    ["later", forecast.later],
  ] as const) {
    if (group.charges.length === 0) continue;
    const shown = group.charges.slice(0, shownCount[key]);
    hidden += group.charges.length - shown.length;
    groups.push({
      key,
      label:
        key === "this-month" ? thisMonthLabel(forecast.today, selectedMonth) : GROUP_LABEL[key],
      count: group.charges.length,
      total: group.total,
      rows: shown.map((c) => ({ ...c, when: when(c) })),
    });
  }
  return { groups, hidden };
}

/** A card lists charges ahead of their date; `date` may carry a time, so only its day is compared. */
export function isFutureDated(date: string, today: string): boolean {
  return date.slice(0, 10) > today;
}

export type BalanceTone = { tone: "unknown" } | { tone: "neutral" | "negative"; balance: number };

/** Balances read neutral; only a negative one is flagged (and never by colour alone). */
export function balanceTone(balance: number | null): BalanceTone {
  if (balance === null) return { tone: "unknown" };
  return { tone: balance < 0 ? "negative" : "neutral", balance };
}

/** A card account's next debit day, as an unpadded "day.month". */
export function debitDayHint(isoDate: string): string {
  const date = toLocalDate(isoDate);
  return `${date.getDate()}.${date.getMonth() + 1}`;
}

export type AccountBalanceView =
  | BalanceTone
  | { tone: "bill"; balance: number }
  | { tone: "bill-charged"; balance: number };

/**
 * An account's figure. A card account's is a bill, a plain amount: never
 * "במינוס", never the negative colour (its estimate is stored as an outflow,
 * the bill is the magnitude). A bill whose debit date has passed without a
 * sync covering it stays the figure, marked by its line (see
 * {@link accountDebitLine}). A bank or prepaid account reads by
 * {@link balanceTone}, an overdrawn one unchanged.
 */
export function accountBalanceView(account: AccountBalance): AccountBalanceView {
  if (bankKindOf(account.bankType) !== "card") return balanceTone(account.balance);
  if (account.chargedDebit) return { tone: "bill-charged", balance: account.chargedDebit.amount };
  if (account.balance === null) return { tone: "unknown" };
  return { tone: "bill", balance: account.balance === 0 ? 0 : -account.balance };
}

/** The line under a card account: its charged-and-unsynced bill, else its next debit day. */
export function accountDebitLine(account: AccountBalance): string | null {
  if (bankKindOf(account.bankType) !== "card") return null;
  if (account.chargedDebit) {
    return `חויב ב-${debitDayHint(account.chargedDebit.date)}, עוד לא סונכרן`;
  }
  if (account.nextDebitDate && account.balance !== 0) {
    return `חיוב קרוב ${debitDayHint(account.nextDebitDate)}`;
  }
  return null;
}

export type BudgetRing = {
  /** Share of the ring drawn, 0–1. */
  fill: number;
  /** Whole percent spent; null when a zero limit meets spend. */
  percent: number | null;
  attention: boolean;
};

/** A budget's ring, from the pace the budgets module computed (CONTEXT.md "budget pace"). */
export function budgetRing(pace: { spentFraction: number; verdict: BudgetVerdict }): BudgetRing {
  const finite = Number.isFinite(pace.spentFraction);
  return {
    fill: finite ? Math.max(0, Math.min(1, pace.spentFraction)) : 1,
    percent: finite ? Math.round(pace.spentFraction * 100) : null,
    attention: verdictNeedsAttention(pace.verdict),
  };
}

export type BudgetTileView =
  | { kind: "pace"; ring: BudgetRing; spent: number; limit: number; verdict: BudgetVerdict }
  | { kind: "unsynced"; limit: number; text: string };

/**
 * A budget on home. `notSynced` is the line for a current month nothing of
 * which has synced, else null: then the limit is listed with that line and no
 * pace (#375), since 0% spent would read as on pace. Decided by that flag,
 * never by the spend, which a bank's rows listed ahead can make non-zero.
 */
export function budgetTileView(pace: BudgetPace, notSynced: string | null): BudgetTileView {
  if (notSynced !== null) return { kind: "unsynced", limit: pace.limit, text: notSynced };
  return {
    kind: "pace",
    ring: budgetRing(pace),
    spent: pace.spent,
    limit: pace.limit,
    verdict: pace.verdict,
  };
}

export type SavingsTargetView =
  | { kind: "result"; netSavings: number; target: number; verdict: SavingsTargetVerdict | null }
  | { kind: "unsynced"; target: number; text: string };

/** The savings target on home, by the same rule as {@link budgetTileView}. */
export function savingsTargetView(
  status: SavingsTargetStatus,
  notSynced: string | null,
): SavingsTargetView {
  if (notSynced !== null) return { kind: "unsynced", target: status.target, text: notSynced };
  return {
    kind: "result",
    netSavings: status.netSavings,
    target: status.target,
    verdict: status.verdict,
  };
}

/**
 * A goal's ladder fill (CONTEXT.md "goal ladder") as a bar width. `current` is
 * already capped server-side; the clamp only keeps the bar inside its track.
 */
export function goalFillPercent(current: number, target: number): number {
  if (target === 0) return 0;
  return Math.max(0, Math.min(100, (current / target) * 100));
}

export type MerchantsView =
  | { kind: "wait" }
  | { kind: "unsynced"; text: string }
  | { kind: "list"; merchants: TopMerchant[] };

/**
 * The month's top merchants: held while their read or the month's sync fact
 * is pending; while nothing of the month has synced, the not-synced line in
 * place of the list and its empty state (#392). Decided by the flag, never by
 * the rows, since a bank lists installments ahead.
 */
export function merchantsView(
  figures: SectionFigures,
  merchants: TopMerchant[] | null,
): MerchantsView {
  if (figures.kind === "wait" || merchants === null) return { kind: "wait" };
  if (figures.notSynced !== null) return { kind: "unsynced", text: figures.notSynced };
  return { kind: "list", merchants };
}

/** Bar widths for the ranked merchants, relative to the list's own largest figure. */
export function merchantBarPercents<T extends { amount: number }>(
  merchants: readonly T[],
): number[] {
  const max = Math.max(0, ...merchants.map((m) => m.amount));
  if (max <= 0) return merchants.map(() => 0);
  return merchants.map((m) => Math.max(0, Math.min(100, (m.amount / max) * 100)));
}

/**
 * The balances the onboarding facts read: the answer, [] once the read
 * failed (known unknown, as the old panel had it), or null while it loads.
 */
export function onboardingBalances<T>(data: T[] | null, failed: boolean): T[] | null {
  return data ?? (failed ? [] : null);
}

/**
 * The setup card will almost surely show: runs are known and none
 * succeeded (only stored balances could still hide it). An empty list is a
 * failed runs read here, since a connection with no run at all is the
 * hero's first-sync state, which hides the sections.
 */
export function expectsOnboarding(runs: readonly { status: SyncRunStatus }[]): boolean {
  return runs.length > 0 && !anyRunSucceeded(runs);
}

/** Some institution's latest run succeeded (the runs are last-per-bank). */
function anyRunSucceeded(runs: readonly { status: SyncRunStatus }[]): boolean {
  return runs.some((run) => run.status === "success");
}

/**
 * The onboarding path's facts, or null while one is still loading (the nudge
 * stays out rather than guess). The sections mount only with a connected
 * institution. Balances exist only once a sync landed, so they cover a bank
 * whose latest run failed after an earlier success (the runs are
 * last-per-bank). A failed balances read is passed as [] (known unknown), so
 * the setup steps still show when the first sync failed.
 */
export function onboardingFacts(
  attention: AttentionCounts | null,
  balances: readonly unknown[] | null,
  runs: readonly { status: SyncRunStatus }[],
): OnboardingPathFacts | null {
  if (attention === null) return null;
  const ran = anyRunSucceeded(runs);
  if (!ran && balances === null) return null;
  return {
    hasCredential: true,
    hasSuccessfulSync: ran || (balances !== null && balances.length > 0),
    uncategorizedCount: attention.uncategorized,
  };
}
