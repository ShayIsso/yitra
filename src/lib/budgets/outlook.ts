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
  byDateThenId,
  computeMonthlySummary,
  outflowContribution,
  reversalCredits,
  toAgorot,
} from "@/lib/analytics";
import { isMonthHistoryComplete } from "@/lib/analytics/history-coverage";
import { israelCalendarDay, monthDataDay, monthFullySynced, syncDayOf } from "@/lib/calendar";
import { reversalCreditsAsOf, type DetectionTransaction } from "@/lib/recurring-detection";
import { isMonthClosed, monthElapsed, type YearMonth } from "./pace";
import { countedRows, type OutlookRow } from "./outlook-rows";
import {
  judgeRecurring,
  recurringTotal,
  type DueRecurringCharge,
  type OutlookRecurringCharge,
} from "./recurring-due";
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
  /**
   * The recurring evidence `recurring` was judged on (`recurringDueThisMonth`'s
   * `transactions`). Reversals are judged on it, as of today and as of the
   * data day, so the hero pairs exactly as the due rule and recurring
   * detection do (#412, #353). No figure reads it. Absent: the month's counted
   * rows pair alone.
   */
  reversalEvidence?: readonly DetectionTransaction[];
  recurring: OutlookRecurringCharge[];
  history: PriorMonthExpenses[];
  /**
   * YYYY-MM-DD from which every current account's data is present: the latest
   * of the accounts' earliest transactions. A prior month is complete only
   * when this reaches back to its first day.
   */
  historyCompleteSince: string | null;
  lastSuccessfulSyncAt: Date | null;
  /**
   * The latest of the connected institutions' latest successful syncs, where
   * `lastSuccessfulSyncAt` is the oldest; null exactly when that is.
   */
  freshestSuccessfulSyncAt: Date | null;
  credentialCount: number;
  sync: { running: boolean; banksDone: number };
};

export type SyncProgress = { running: boolean; banksDone: number; banksTotal: number };

export type ProjectionBasis = "usual-month" | "this-month-pace";

export type Projection = {
  /**
   * Where the month lands: spend by the data day, less credits since, +
   * projected variable spend + recurring still due as of the data day; never
   * below spent + recurring still due today.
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

/** How far the open month's data reaches; every open (not closed) month state carries it. */
export type OutlookDataReach = {
  /**
   * Day of the month the data reaches (CONTEXT.md "data day"); null when
   * the last sync predates the month, so nothing of it has been imported.
   */
  dataDay: number | null;
  /**
   * Whether some connected institution's latest successful sync falls in
   * the month (on the home calendar day). Without a data day this tells
   * "nothing synced" from a fresher institution already in; rows can't,
   * since a bank lists installments ahead.
   */
  anySyncedThisMonth: boolean;
};

export type MonthOutlook =
  | { state: "no-connection" }
  | { state: "first-sync"; progress: SyncProgress }
  | ({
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
    } & OutlookDataReach)
  | ({ state: "thin-history"; spent: number; asOf: Date; stale: boolean } & OutlookDataReach)
  | ({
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
    } & OutlookDataReach)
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
      /** The month isn't fully synced as of `asOf` (CONTEXT.md "fully synced"). */
      mayBeIncomplete: boolean;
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
 * The month's net spend dated after the data day — a fresher institution's
 * rows, or rows a bank lists ahead (CONTEXT.md "data day", `outlook-store`) —
 * read the way the projection counts it: `net` is all of it, `standingBy(day)`
 * the part through `day` that no later row takes back (a running minimum from
 * the end, so it never falls), and `creditBase` the credit that no earlier
 * debit after the data day accounts for, which lowers the model's base.
 */
function spendAfterDataDay(daily: readonly number[], dataDay: number) {
  const cumulative: number[] = [];
  let net = 0;
  for (const amount of daily.slice(dataDay)) cumulative.push((net += amount));
  const standing = new Array<number>(cumulative.length);
  let lowest = net;
  for (let i = cumulative.length - 1; i >= 0; i--) {
    lowest = Math.min(lowest, cumulative[i]);
    standing[i] = lowest;
  }
  return {
    net,
    creditBase: Math.min(0, standing[0] ?? 0),
    standingBy: (day: number): number => standing[day - dataDay - 1] ?? net,
  };
}

/**
 * Of a series' postings the data day saw, every one reversed since, the one
 * that stays in the base as its stand-in: among those reversed after the data
 * day, the one nearest the series amount (equally near: the earlier), so the
 * base never hangs on which posted first. None when every reversal is dated
 * on or before the data day.
 */
function standInPosting<P extends { row: OutlookRow; reversal: { id: string; date: string } }>(
  postings: readonly P[],
  seriesAmount: number,
  dataDate: string,
): P | undefined {
  const gap = ({ row }: P) =>
    Math.abs(toAgorot(outflowContribution(row.chargedAmount) - seriesAmount));
  return postings
    .filter(({ reversal }) => reversal.date > dataDate)
    .sort((a, b) => gap(a) - gap(b) || byDateThenId(a.row, b.row))
    .at(0);
}

/** The reversal pairing the outlook judges on (CONTEXT.md "reversed posting"). */
type ReversalPairing = {
  /** The postings reversed as of `day`: only credits dated by then reverse anything. */
  reversedAsOf(day: string): ReadonlySet<string>;
  /** Each posting reversed as of today, with the credit that reversed it. */
  creditsToday: ReadonlyMap<string, { id: string; date: string }>;
};

/**
 * The due rule's own pairing over its evidence, so the hero and the due list
 * agree by construction (#353); without it, the month's counted rows alone.
 */
function reversalPairing(
  evidence: readonly DetectionTransaction[] | undefined,
  counted: readonly OutlookRow[],
  today: string,
): ReversalPairing {
  const creditsAsOf = evidence
    ? (day: string) => reversalCreditsAsOf(evidence, day)
    : (day: string) => reversalCredits(counted.filter((r) => r.date <= day));
  const dateOf = new Map([...(evidence ?? []), ...counted].map((r) => [r.id, r.date]));
  const onToday = creditsAsOf(today);
  return {
    reversedAsOf: (day) =>
      day === today ? new Set(onToday.keys()) : new Set(creditsAsOf(day).keys()),
    creditsToday: new Map(
      [...onToday].map(([posting, credit]) => [posting, { id: credit, date: dateOf.get(credit)! }]),
    ),
  };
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
  pairing: ReversalPairing;
  spent: number;
  usualMonth: number;
  recurring: readonly OutlookRecurringCharge[];
  /** The outlook's due charges: still due as of today. */
  dueToday: readonly DueRecurringCharge[];
  month: YearMonth;
  dataDay: number | null;
  dayOfMonth: number;
  daysInMonth: number;
}): { projection: Projection; basis: ProjectionBasis } {
  const { counted, pairing, spent, usualMonth, month, dataDay, dayOfMonth, daysInMonth } = args;
  const daysWithData = dataDay ?? 0;
  const dataDate = dataDay === null ? null : isoDay(month, dataDay);
  const monthStart = isoDay(month, 1);
  const monthEnd = isoDay(month, daysInMonth);

  const daily = dailyNetExpense(counted, dayOfMonth);
  let cum = 0;
  const actual = daily.slice(0, daysWithData).map((amount) => toAgorot((cum += amount)));
  const spentByDataDay =
    dataDay === null ? 0 : spent - daily.slice(daysWithData).reduce((sum, a) => sum + a, 0);

  const chargesAsOfDataDay = asOfDataDay(args.recurring, counted, dataDate);
  const { arrived, due, arrivedInSpent } = judgeRecurring(
    chargesAsOfDataDay,
    counted.filter((r) => dataDate !== null && r.date <= dataDate),
    monthEnd,
    dataDate ?? monthStart,
    dataDate,
    dataDate === null ? new Set() : pairing.reversedAsOf(dataDate),
  );

  // A series the data day saw arrive, every posting it saw reversed since
  // (#362): as of the data day it had arrived, so the model never lands it.
  // One of those postings stays in the base as the charge's stand-in, so its
  // reversal must not lower the base; the charge is then due again (the floor
  // lands it) or posted again (a row the floor holds), and is counted once.
  // Gated on the postings, not on today's due set: a charge reversed and
  // posted again after the data day is not due, yet still needs its stand-in.
  const standInReversals = new Set<string>();
  if (dataDate !== null) {
    const reversedBy = pairing.creditsToday;
    const rowById = new Map(counted.map((r) => [r.id, r]));
    for (const c of chargesAsOfDataDay) {
      const seen = c.postingIds ?? [];
      if (!c.arrived || seen.length === 0 || !seen.every((id) => reversedBy.has(id))) continue;
      const postings = seen.map((id) => ({ row: rowById.get(id)!, reversal: reversedBy.get(id)! }));
      const standIn = standInPosting(postings, c.amount, dataDate);
      if (standIn) standInReversals.add(standIn.reversal.id);
    }
  }
  const after = spendAfterDataDay(
    dailyNetExpense(
      counted.filter((r) => !standInReversals.has(r.id)),
      dayOfMonth,
    ),
    daysWithData,
  );

  // Recurring charges are placed on their own dates, so both rates are of
  // variable spend only — rent on day 1 must not be extrapolated across the
  // month. A usual month holds every monthly series once but a quarterly or
  // annual one only now and then, so history sheds monthly charges only.
  const monthlyRecurring = [...arrived, ...due]
    .filter((c) => c.cadence === "monthly")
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
  // later keeps its date.
  const landings = (charges: readonly DueRecurringCharge[]) => {
    const byDay = new Map<number, number>();
    for (const c of charges) {
      const expected = c.expectedDate < monthStart ? 0 : dayOf(c.expectedDate);
      const landDay = Math.min(daysInMonth, Math.max(expected, daysWithData + 1));
      byDay.set(landDay, (byDay.get(landDay) ?? 0) + c.amount);
    }
    return byDay;
  };
  // The model lands what was due on the data day, one that posted after it
  // too: the floor keeps that posting from counting twice. The floor lands
  // today's due set, not the data day's, since such a posting is in the rows.
  const landing = landings(due);
  const stillDue = landings(args.dueToday);

  // The floor (CONTEXT.md "month outlook"): spend that stands by a day plus
  // what is still due today. Anchored on `spent`, so the month ends on no
  // less than spent + recurring still due, to the agora.
  const floorOn = (day: number, dueLanded: number) =>
    spent - (after.net - after.standingBy(day)) + dueLanded;

  let model = spentByDataDay;
  let dueLanded = 0;
  const projected: number[] = [];
  if (dataDay !== null) {
    model += landing.get(dataDay) ?? 0;
    projected.push(toAgorot(model));
  }
  model += after.creditBase;
  for (let d = daysWithData + 1; d <= daysInMonth; d++) {
    model += rate + (landing.get(d) ?? 0);
    dueLanded += stillDue.get(d) ?? 0;
    projected.push(toAgorot(Math.max(model, floorOn(d, dueLanded))));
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
 * search starts on the first projected day. From there the path never falls
 * (`spendAfterDataDay`), so a crossing stays crossed: the month ends over
 * the target exactly when there is one, and the forecast's month end never
 * contradicts it.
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
      mayBeIncomplete: !monthFullySynced(asOf, month),
    };
  }

  const elapsed = monthElapsed(month, today);
  if (elapsed.dayOfMonth === 0) {
    throw new RangeError("monthOutlook: the month has not started yet");
  }

  const counted = countedRows(input.rows, month, today);
  const spent = computeMonthlySummary(counted).expenses;
  const usualMonth = usualMonthOf(input);
  const dataDay = monthDataDay(month, today, syncDayOf(asOf));
  const reach: OutlookDataReach = {
    dataDay,
    anySyncedThisMonth:
      input.freshestSuccessfulSyncAt !== null &&
      israelCalendarDay(input.freshestSuccessfulSyncAt) >= isoDay(month, 1),
  };

  if (target === null) {
    if (usualMonth === null) return { state: "thin-history", spent, asOf, stale, ...reach };
    return {
      state: "no-target",
      spent,
      usualMonth,
      suggestedTarget: suggestTarget(usualMonth),
      asOf,
      stale,
      ...reach,
    };
  }

  const monthEnd = isoDay(month, elapsed.daysInMonth);
  const pairing = reversalPairing(input.reversalEvidence, counted, today);
  const { due: dueCharges } = judgeRecurring(
    input.recurring,
    counted,
    monthEnd,
    today,
    syncDayOf(asOf).israelDay,
    pairing.reversedAsOf(today),
  );
  const dueRecurring = recurringTotal(dueCharges);

  const remaining = toAgorot(target - spent - dueRecurring);
  const daysLeft = elapsed.daysInMonth - elapsed.dayOfMonth + 1;

  const projected =
    usualMonth === null
      ? null
      : project({
          counted,
          pairing,
          spent,
          usualMonth,
          recurring: input.recurring,
          dueToday: dueCharges,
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
    ...reach,
    projection: projected?.projection ?? null,
    crossingDate: projected
      ? crossingDateOf(projected.projection.projected, remaining, target, month, dataDay)
      : null,
    projectionBasis: projected?.basis ?? null,
    asOf,
    stale,
  };
}
