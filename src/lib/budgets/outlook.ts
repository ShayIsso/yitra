/**
 * The month outlook (#312 "Month outlook"): what's left of the month's expense
 * target, as of the last successful sync. Pure — no DB, no clock; `today` and
 * `now` are passed in like the rest of the pace core. The home screen renders
 * the returned state and never recomputes money.
 *
 * Spent follows the app's financial rules rather than restating them: totals
 * come from analytics' `computeMonthlySummary` (CONTEXT.md "net outflow"), so a
 * refund offsets spend, transfer/ignore are invisible and investment is not an
 * expense. On top of that the outlook drops two kinds of row a month-to-date
 * figure must not count: rows dated after `today` (scheduled and installment
 * rows the bank already lists) and the flagged settlement lump
 * (`excludeSettlementLumps`). Analytics applies that rule to per-category
 * figures only and keeps month totals type-driven; the outlook's spent is a
 * month total that applies it too (#328), because the hero must not read an
 * unreconciled bill lump as this month's spending. Pending rows count as
 * stored: the import's pending lifecycle already supersedes and sweeps them, so
 * a row beside a same-looking one is a repeat purchase.
 */
import {
  computeMonthlySummary,
  excludeSettlementLumps,
  outflowContribution,
  reversedPostingIds,
  toAgorot,
  type AnalyticsTransaction,
  type ReconciliationRole,
} from "@/lib/analytics";
import { isMonthHistoryComplete } from "@/lib/analytics/history-coverage";
import { israelCalendarDay } from "@/lib/calendar";
import { isMonthClosed, monthElapsed, type YearMonth } from "./pace";
import { isSyncStale } from "./staleness";
import { THIN_HISTORY_MIN_FULL_MONTHS } from "./thin-history";

export { STALE_SYNC_AFTER_MS } from "./staleness";
export { THIN_HISTORY_MIN_FULL_MONTHS } from "./thin-history";

/** "Usual month" averages at most this many of the latest complete prior months. */
export const USUAL_MONTH_SPAN = 3;

/**
 * The projection leans on the usual month at the start of the month and on
 * this month's pace later: the history weight decays linearly to zero over
 * this many days (a few days of pace are noise).
 */
export const HISTORY_WEIGHT_DECAY_DAYS = 14;

/**
 * This month's pace is spread over at least this many days, so one large
 * purchase in the first days reads as a purchase, not a daily rate.
 */
export const PACE_MIN_DAYS = 7;

/**
 * Friendly rounding for the suggested target: the usual month rounded UP to
 * the first step whose ceiling it is under, so a usual month never reads as
 * over its own suggestion.
 */
export const SUGGESTED_TARGET_STEPS: readonly { below: number; step: number }[] = [
  { below: 1000, step: 100 },
  { below: 10000, step: 500 },
  { below: Infinity, step: 1000 },
];

export type OutlookRow = {
  id: string;
  /** YYYY-MM-DD, `transactions.date`. */
  date: string;
  description: string;
  chargedAmount: number;
  /** Pairs a `reversed posting` with its credit. */
  categoryId: string | null;
  categoryType: AnalyticsTransaction["categoryType"];
  reconciliationRole: ReconciliationRole | null;
};

/** One live recurring series' charge for the month (CONTEXT.md "projected charge"). */
export type OutlookRecurringCharge = {
  id: string;
  /** Expected charge, positive shekels. */
  amount: number;
  /** YYYY-MM-DD: the projected date, or the observed one once it posted. */
  expectedDate: string;
  /** Posted this month as a row counted in spent. */
  arrived: boolean;
  /**
   * Ids of the month's spend rows the series posted through. A series whose
   * every posting is a `reversed posting` has not arrived, whatever `arrived`
   * says. Absent: `arrived` is taken as given (the store always sets it).
   */
  postingIds?: readonly string[];
  /**
   * Posted this month, but as a row spent doesn't count yet (uncategorized):
   * still due, never late — the bill came, it just isn't categorized.
   */
  awaitingCategory: boolean;
  cadence: "monthly" | "quarterly" | "annual";
};

/** A prior month's expenses, computed by the same spend rules as the outlook month. */
export type PriorMonthExpenses = { month: YearMonth; expenses: number };

export type MonthOutlookInput = {
  month: YearMonth;
  /** YYYY-MM-DD, the budgets calendar-day convention. */
  today: string;
  /** The instant staleness is measured from. */
  now: Date;
  /** The monthly expense target; a suggestion is never passed in here. */
  target: number | null;
  /** Every stored row dated inside `month`, any category type and status. */
  rows: OutlookRow[];
  recurring: OutlookRecurringCharge[];
  history: PriorMonthExpenses[];
  /**
   * YYYY-MM-DD from which every current account's data is present: the latest
   * of the accounts' earliest transactions. A prior month is complete only
   * when this reaches back to its first day.
   */
  historyCompleteSince: string | null;
  lastSuccessfulSyncAt: Date | null;
  credentialCount: number;
  sync: { running: boolean; banksDone: number };
};

export type SyncProgress = { running: boolean; banksDone: number; banksTotal: number };

/** A recurring charge once `monthOutlook` has judged its arrival. */
type JudgedRecurringCharge = Omit<OutlookRecurringCharge, "postingIds">;

export type DueRecurringCharge = JudgedRecurringCharge & {
  /** Its expected date has passed and it hasn't posted: still owed, any day. */
  late: boolean;
};

export type ProjectionBasis = "usual-month" | "this-month-pace";

export type Projection = {
  /**
   * Where the month lands: spend by the data day + projected variable spend +
   * recurring still due as of the data day, never below what is spent.
   */
  total: number;
  /** Cumulative net spend, index 0 = day 1, through the data day; empty without one. */
  actual: number[];
  /**
   * Cumulative projected spend through the month's last day, index 0 = the
   * data day (where `actual` ends), or day 1 when there is no data day.
   */
  projected: number[];
};

export type MonthOutlook =
  | { state: "no-connection" }
  | { state: "first-sync"; progress: SyncProgress }
  | {
      state: "no-target";
      spent: number;
      /**
       * Nullable per the #312 contract; `monthOutlook` itself answers thin
       * history with `thin-history`, so it returns these non-null.
       */
      usualMonth: number | null;
      /** Only ever a suggestion: confirming it goes through the monthly-targets write path. */
      suggestedTarget: number | null;
      asOf: Date;
      stale: boolean;
    }
  | { state: "thin-history"; spent: number; asOf: Date; stale: boolean }
  | {
      state: "active";
      target: number;
      spent: number;
      dueRecurring: number;
      dueCharges: DueRecurringCharge[];
      /** target − spent − due. Negative when over: never clamped to zero. */
      remaining: number;
      /** Days left including today. */
      daysLeft: number;
      /** max(remaining, 0) ÷ daysLeft. */
      perDay: number;
      /** −remaining when over target, else null. */
      overBy: number | null;
      /**
       * Day of the month the data reaches (CONTEXT.md "data day"); null when
       * the last sync predates the month, so nothing of it has been imported.
       */
      dataDay: number | null;
      /** Null when history is thin. */
      projection: Projection | null;
      /**
       * YYYY-MM-DD of the first day the projection exceeds the target; null when
       * it doesn't, and null whenever `overBy` is set. A stale sync can put it
       * on an unsynced day up to today: crossed or not, nobody has seen yet.
       */
      crossingDate: string | null;
      /**
       * Which side contributes more to the projected variable spend — the usual
       * month's rate or this month's pace; null with no projection.
       */
      projectionBasis: ProjectionBasis | null;
      asOf: Date;
      stale: boolean;
    }
  | {
      state: "closed";
      income: number;
      expenses: number;
      net: number;
      target: number | null;
      overBy: number | null;
      /** A closed month still stands on the last sync: its rows can arrive days late. */
      asOf: Date;
      stale: boolean;
    };

/**
 * Whether `month` has begun on the home calendar day (`israelCalendarDay`) —
 * the outlook's precondition.
 */
export function hasOutlookMonthStarted(month: YearMonth, now: Date): boolean {
  return monthElapsed(month, israelCalendarDay(now)).dayOfMonth > 0;
}

const dayOf = (isoDate: string): number => Number(isoDate.slice(8, 10));

function monthKey(month: YearMonth): string {
  return `${month.year}-${String(month.month).padStart(2, "0")}`;
}

function isoDay(month: YearMonth, day: number): string {
  return `${monthKey(month)}-${String(day).padStart(2, "0")}`;
}

/**
 * The month's rows that count, through `throughDate` inclusive: inside the
 * month, not future-dated, and not the flagged settlement lump.
 */
function countedRows(rows: readonly OutlookRow[], month: YearMonth, throughDate: string) {
  const prefix = `${monthKey(month)}-`;
  return excludeSettlementLumps(rows).filter(
    (r) => r.date.startsWith(prefix) && r.date <= throughDate,
  );
}

/**
 * Ids of the month's rows that add to spend: expense-typed and not the flagged
 * lump. A recurring series has arrived only through one of these.
 */
export function spendRowIds(rows: readonly OutlookRow[]): Set<string> {
  return new Set(
    excludeSettlementLumps(rows)
      .filter((r) => r.categoryType === "expense")
      .map((r) => r.id),
  );
}

/** A whole month by the outlook's rules. */
function wholeMonthSummary(rows: readonly OutlookRow[], month: YearMonth) {
  const { daysInMonth } = monthElapsed(month, isoDay(month, 1));
  return computeMonthlySummary(countedRows(rows, month, isoDay(month, daysInMonth)));
}

/**
 * A month's expenses by the outlook's rules — what the DB wrapper reports as a
 * prior month's history, so the usual month and this month's spend agree.
 */
export function outlookMonthExpenses(rows: readonly OutlookRow[], month: YearMonth): number {
  return wholeMonthSummary(rows, month).expenses;
}

/**
 * Arrival judged against the counted rows (CONTEXT.md "month outlook",
 * "reversed posting"). The store cannot judge it: reversal pairing needs the
 * same counted rows spent is computed from.
 *
 * `arrivedInSpent` is what the arrived charges put in spent, the amount the
 * pace takes out of it. A series with no reversed posting counts its whole
 * amount, as it always has; one that arrived beside a reversed posting counts
 * at most what its unreversed postings hold, so a reversal never zeroes the
 * pace.
 */
function judgeArrivals(
  recurring: readonly OutlookRecurringCharge[],
  counted: readonly OutlookRow[],
): { recurring: JudgedRecurringCharge[]; arrivedInSpent: number } {
  const reversed = reversedPostingIds(counted);
  const outflowById = new Map(counted.map((r) => [r.id, outflowContribution(r.chargedAmount)]));
  let arrivedInSpent = 0;
  const judged = recurring.map(({ postingIds = [], ...charge }) => {
    if (!charge.arrived) return charge;
    const standing = postingIds.filter((id) => !reversed.has(id));
    if (standing.length === postingIds.length) {
      arrivedInSpent += charge.amount;
      return charge;
    }
    if (standing.length === 0) return { ...charge, arrived: false };
    const held = standing.reduce((sum, id) => sum + (outflowById.get(id) ?? 0), 0);
    arrivedInSpent += Math.min(charge.amount, held);
    return charge;
  });
  return { recurring: judged, arrivedInSpent };
}

/**
 * The recurring charges as the data day saw them: a posting dated after it
 * was not yet known, so a series whose every posting is later had not
 * arrived. A posting the rows don't date is kept, and so is a series with no
 * postings listed (`arrived` taken as given).
 */
function asOfDataDay(
  recurring: readonly OutlookRecurringCharge[],
  rows: readonly OutlookRow[],
  dataDate: string | null,
): OutlookRecurringCharge[] {
  const dateById = new Map(rows.map((r) => [r.id, r.date]));
  const seen = (id: string) => {
    const date = dateById.get(id);
    return date === undefined || (dataDate !== null && date <= dataDate);
  };
  return recurring.map((c) => {
    if (c.postingIds === undefined || c.postingIds.length === 0) return c;
    const postingIds = c.postingIds.filter(seen);
    return { ...c, postingIds, arrived: c.arrived && postingIds.length > 0 };
  });
}

/**
 * The Israel calendar day the last successful sync's data reaches, capped at
 * `today` (a clock ahead of ours); null when it predates the month's first day.
 */
function dataDayOf(month: YearMonth, today: string, syncedAt: Date): number | null {
  const synced = israelCalendarDay(syncedAt);
  const reached = synced < today ? synced : today;
  return reached < isoDay(month, 1) ? null : dayOf(reached);
}

const ordinal = (month: YearMonth): number => month.year * 12 + month.month;

/** Mean of the latest complete prior months with expense data, or null when history is thin. */
function usualMonthOf(input: MonthOutlookInput): number | null {
  const full = input.history
    .filter((h) => ordinal(h.month) < ordinal(input.month))
    .filter((h) => h.expenses > 0 && isMonthHistoryComplete(h.month, input.historyCompleteSince))
    .sort((a, b) => ordinal(b.month) - ordinal(a.month));
  if (full.length < THIN_HISTORY_MIN_FULL_MONTHS) return null;
  const used = full.slice(0, USUAL_MONTH_SPAN);
  return toAgorot(used.reduce((sum, h) => sum + h.expenses, 0) / used.length);
}

function suggestTarget(usualMonth: number): number {
  const { step } = SUGGESTED_TARGET_STEPS.find((s) => usualMonth < s.below)!;
  return Math.max(step, Math.ceil(usualMonth / step) * step);
}

function dailyNetExpense(rows: readonly OutlookRow[], days: number): number[] {
  const daily = new Array<number>(days).fill(0);
  for (const r of rows) {
    if (r.categoryType !== "expense") continue;
    const d = dayOf(r.date);
    if (d >= 1 && d <= days) daily[d - 1] += outflowContribution(r.chargedAmount);
  }
  return daily;
}

/**
 * The projection stands on the data day (CONTEXT.md "data day"): this month's
 * pace and the recurring charges still to land are judged on the rows through
 * it, and the path runs on from what had been spent by then. Days after it
 * are unknown, never zero-spend days, so the pace and the history weight
 * count only days with data.
 */
function project(args: {
  /** The month's counted rows through today. */
  counted: OutlookRow[];
  spent: number;
  usualMonth: number;
  recurring: readonly OutlookRecurringCharge[];
  month: YearMonth;
  dataDay: number | null;
  dayOfMonth: number;
  daysInMonth: number;
}): { projection: Projection; basis: ProjectionBasis } {
  const { counted, spent, usualMonth, month, dataDay, dayOfMonth, daysInMonth } = args;
  const daysWithData = dataDay ?? 0;
  const dataDate = dataDay === null ? null : isoDay(month, dataDay);
  const monthStart = isoDay(month, 1);
  const monthEnd = isoDay(month, daysInMonth);

  const daily = dailyNetExpense(counted, dayOfMonth);
  let cum = 0;
  const actual = daily.slice(0, daysWithData).map((amount) => toAgorot((cum += amount)));
  // Rows can date after the data day: it follows the institution synced
  // longest ago (`outlook-store`), so a fresher one has reported later days,
  // and a bank can list rows ahead. The model's rate covers those days; the
  // rows only floor the path, so no day is counted twice.
  const afterDataDay = daily.slice(daysWithData);
  const spentByDataDay =
    dataDay === null ? 0 : spent - afterDataDay.reduce((sum, amount) => sum + amount, 0);

  const { recurring, arrivedInSpent } = judgeArrivals(
    asOfDataDay(args.recurring, counted, dataDate),
    counted.filter((r) => dataDate !== null && r.date <= dataDate),
  );

  // Recurring charges are placed on their own dates, so both rates are of
  // variable spend only — rent on day 1 must not be extrapolated across the
  // month. A usual month holds every monthly series once but a quarterly or
  // annual one only now and then, so history sheds monthly charges only.
  const monthlyRecurring = recurring
    .filter((c) => c.cadence === "monthly" && (c.arrived || c.expectedDate <= monthEnd))
    .reduce((sum, c) => sum + c.amount, 0);
  const paceRate =
    Math.max(0, spentByDataDay - arrivedInSpent) / Math.max(daysWithData, PACE_MIN_DAYS);
  const historyRate = Math.max(0, usualMonth - monthlyRecurring) / daysInMonth;
  const historyWeight = Math.max(0, 1 - daysWithData / HISTORY_WEIGHT_DECAY_DAYS);
  const historyPart = historyWeight * historyRate;
  const pacePart = (1 - historyWeight) * paceRate;
  const rate = historyPart + pacePart;
  const basis: ProjectionBasis =
    pacePart > historyPart || (pacePart === historyPart && historyWeight <= 0.5)
      ? "this-month-pace"
      : "usual-month";

  // A charge still due on the data day and expected by then — late as far as
  // the data knows, possibly since last month — lands on the next day; on the
  // month's last day there is no next day, so it lands that day. One expected
  // later keeps its date. One that posted after the data day lands too: the
  // floor below keeps its posting from counting twice.
  const landing = new Map<number, number>();
  for (const c of recurring) {
    if (c.arrived || c.expectedDate > monthEnd) continue;
    const expected = c.expectedDate < monthStart ? 0 : dayOf(c.expectedDate);
    const landDay = Math.min(daysInMonth, Math.max(expected, daysWithData + 1));
    landing.set(landDay, (landing.get(landDay) ?? 0) + c.amount);
  }

  // The path never drops below what is already known to be spent by a day.
  let model = spentByDataDay;
  let known = spentByDataDay;
  const projected: number[] = [];
  if (dataDay !== null) {
    model += landing.get(dataDay) ?? 0;
    projected.push(toAgorot(model));
  }
  for (let d = daysWithData + 1; d <= daysInMonth; d++) {
    model += rate + (landing.get(d) ?? 0);
    known += afterDataDay[d - daysWithData - 1] ?? 0;
    projected.push(toAgorot(Math.max(model, known)));
  }

  return {
    projection: { total: projected[projected.length - 1], actual, projected },
    basis,
  };
}

/**
 * Null once the month is already committed over target (`overBy` is set):
 * spent plus what's due exceeds it whatever the variable pace does, so a
 * crossing date would only restate the overage. Never the data day itself:
 * that point is synced spend a later refund may already have offset, so the
 * search starts on the first projected day.
 */
function crossingDateOf(
  projected: readonly number[],
  remaining: number,
  target: number,
  month: YearMonth,
  dataDay: number | null,
): string | null {
  if (remaining < 0) return null;
  const from = dataDay === null ? 0 : 1;
  const index = projected.findIndex((cum, i) => i >= from && cum > target);
  return index === -1 ? null : isoDay(month, (dataDay ?? 1) + index);
}

export function monthOutlook(input: MonthOutlookInput): MonthOutlook {
  if (input.credentialCount === 0) return { state: "no-connection" };
  if (input.lastSuccessfulSyncAt === null) {
    return {
      state: "first-sync",
      progress: { ...input.sync, banksTotal: input.credentialCount },
    };
  }

  const { month, today, target } = input;
  const asOf = input.lastSuccessfulSyncAt;
  const stale = isSyncStale(input.now.getTime() - asOf.getTime());

  if (isMonthClosed(month, today)) {
    const summary = wholeMonthSummary(input.rows, month);
    return {
      state: "closed",
      income: toAgorot(summary.income),
      expenses: summary.expenses,
      net: toAgorot(summary.netSavings),
      target,
      overBy:
        target !== null && summary.expenses > target ? toAgorot(summary.expenses - target) : null,
      asOf,
      stale,
    };
  }

  const elapsed = monthElapsed(month, today);
  if (elapsed.dayOfMonth === 0) {
    throw new RangeError("monthOutlook: the month has not started yet");
  }

  const counted = countedRows(input.rows, month, today);
  const spent = computeMonthlySummary(counted).expenses;
  const usualMonth = usualMonthOf(input);

  if (target === null) {
    if (usualMonth === null) return { state: "thin-history", spent, asOf, stale };
    return {
      state: "no-target",
      spent,
      usualMonth,
      suggestedTarget: suggestTarget(usualMonth),
      asOf,
      stale,
    };
  }

  const monthEnd = isoDay(month, elapsed.daysInMonth);
  const { recurring } = judgeArrivals(input.recurring, counted);
  const dueCharges = recurring
    .filter((c) => !c.arrived && c.expectedDate <= monthEnd)
    .map((c) => ({ ...c, late: !c.awaitingCategory && c.expectedDate < today }));
  const dueRecurring = toAgorot(dueCharges.reduce((sum, c) => sum + c.amount, 0));

  const remaining = toAgorot(target - spent - dueRecurring);
  const daysLeft = elapsed.daysInMonth - elapsed.dayOfMonth + 1;
  const dataDay = dataDayOf(month, today, asOf);

  const projected =
    usualMonth === null
      ? null
      : project({
          counted,
          spent,
          usualMonth,
          recurring: input.recurring,
          month,
          dataDay,
          dayOfMonth: elapsed.dayOfMonth,
          daysInMonth: elapsed.daysInMonth,
        });

  return {
    state: "active",
    target,
    spent,
    dueRecurring,
    dueCharges,
    remaining,
    daysLeft,
    perDay: toAgorot(Math.max(0, remaining) / daysLeft),
    overBy: remaining < 0 ? toAgorot(-remaining) : null,
    dataDay,
    projection: projected?.projection ?? null,
    crossingDate: projected
      ? crossingDateOf(projected.projection.projected, remaining, target, month, dataDay)
      : null,
    projectionBasis: projected?.basis ?? null,
    asOf,
    stale,
  };
}
