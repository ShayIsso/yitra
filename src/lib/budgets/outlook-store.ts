/**
 * Gathers `monthOutlook`'s inputs behind a store (ADR-0007) and calls the pure
 * core. Rows are read one calendar month at a time through analytics' single
 * month query, the window every Dashboard and budget figure uses, so the
 * outlook's spend agrees with them.
 */
import { historyCompleteSince, type AccountHistoryStart } from "@/lib/analytics/history-coverage";
import { isBankType } from "@/lib/bank-registry";
import type { DetectionTransaction, PersistedRecurringPattern } from "@/lib/recurring-detection";
import type { SyncRunSummary } from "@/lib/sync/runs";
import {
  monthOutlook,
  outlookMonthExpenses,
  type MonthOutlook,
  type PriorMonthExpenses,
} from "./outlook";
import type { OutlookRow } from "./outlook-rows";
import type { YearMonth } from "./pace";
import { recurringDueThisMonth } from "./recurring-due";

/** Prior months read for the usual month; it averages at most the latest three complete ones. */
const HISTORY_MONTHS = 12;

export type MonthOutlookStore = {
  /** Every transaction dated in the calendar month. */
  loadMonth(month: YearMonth): Promise<OutlookRow[]>;
  /** Each bank account's earliest stored transaction (YYYY-MM-DD), with its credential. */
  accountHistoryStarts(): Promise<AccountHistoryStart[]>;
  expenseTarget(): Promise<number | null>;
  /** Non-canceled series and the money-out evidence that judges their liveness (ADR-0012). */
  recurring(): Promise<{
    patterns: PersistedRecurringPattern[];
    transactions: DetectionTransaction[];
  }>;
  /** Institution id of every stored credential, retired institutions included. */
  credentialBankTypes(): Promise<string[]>;
  /** The latest run per institution, any status. */
  lastRunPerBank(): Promise<SyncRunSummary[]>;
  /** Per institution, when its latest run that finished successfully finished. */
  lastRecordedSuccessPerBank(): Promise<{ bank: string; finishedAt: Date }[]>;
  /** When the install's first successful run finished, or null when none has. */
  firstRecordedSuccessAt(): Promise<Date | null>;
  /** When the in-progress sync run began, or null when none is running. */
  syncRunningSince(): Promise<Date | null>;
};

export type OutlookClock = {
  /** YYYY-MM-DD. */
  today: string;
  now: Date;
};

function addMonths(month: YearMonth, delta: number): YearMonth {
  const index = month.year * 12 + (month.month - 1) + delta;
  return { year: Math.floor(index / 12), month: (index % 12) + 1 };
}

/**
 * The connected institutions' latest successful syncs, oldest and freshest.
 * The data is complete up to the OLDEST, the same worst-case reading the
 * freshness pill takes — one freshly synced bank must not hide another's old
 * data. Both null throughout the first run (no success predates it), so the
 * home screen keeps showing that run's progress instead of one bank's partial
 * month.
 */
function successfulSyncs(
  successes: { bank: string; finishedAt: Date }[],
  credentialBankTypes: string[],
  firstSuccess: Date | null,
  runningSince: Date | null,
): { oldest: Date | null; freshest: Date | null } {
  const none = { oldest: null, freshest: null };
  if (firstSuccess === null) return none;
  if (runningSince !== null && firstSuccess.getTime() >= runningSince.getTime()) return none;
  const current = new Set(credentialBankTypes);
  const times = successes.filter((s) => current.has(s.bank)).map((s) => s.finishedAt.getTime());
  if (times.length === 0) return none;
  return { oldest: new Date(Math.min(...times)), freshest: new Date(Math.max(...times)) };
}

/**
 * Connected credentials whose institution's run finished during the current
 * sync — same unit as `banksTotal` (credentials). A run left over from an
 * earlier attempt started before the current one and is not progress.
 */
function credentialsDone(
  credentialBankTypes: string[],
  lastRuns: SyncRunSummary[],
  runningSince: Date | null,
): number {
  if (runningSince === null) return 0;
  const finishedNow = new Set(
    lastRuns
      .filter((r) => r.finishedAt !== null && r.startedAt.getTime() >= runningSince.getTime())
      .map((r) => r.bank),
  );
  return credentialBankTypes.filter((bank) => finishedNow.has(bank)).length;
}

export async function getMonthOutlookWithStore(
  month: YearMonth,
  clock: OutlookClock,
  store: MonthOutlookStore,
): Promise<MonthOutlook> {
  const priorMonths = Array.from({ length: HISTORY_MONTHS }, (_, i) => addMonths(month, -(i + 1)));
  const [
    monthRows,
    priorRows,
    accountStarts,
    target,
    recurring,
    storedBankTypes,
    lastRuns,
    successes,
    firstSuccess,
    runningSince,
  ] = await Promise.all([
    store.loadMonth(month),
    Promise.all(priorMonths.map((m) => store.loadMonth(m))),
    store.accountHistoryStarts(),
    store.expenseTarget(),
    store.recurring(),
    store.credentialBankTypes(),
    store.lastRunPerBank(),
    store.lastRecordedSuccessPerBank(),
    store.firstRecordedSuccessAt(),
    store.syncRunningSince(),
  ]);

  // ADR-0013 §4: a stored id the registry no longer knows cannot sync, so it
  // is not connected: it neither counts as a bank nor holds the outlook stale.
  const bankTypes = storedBankTypes.filter(isBankType);

  const synced = successfulSyncs(successes, bankTypes, firstSuccess, runningSince);

  const history: PriorMonthExpenses[] = priorMonths.map((prior, i) => ({
    month: prior,
    expenses: outlookMonthExpenses(priorRows[i], prior),
  }));

  return monthOutlook({
    month,
    today: clock.today,
    now: clock.now,
    target,
    rows: monthRows,
    recurring: recurringDueThisMonth({
      month,
      today: clock.today,
      patterns: recurring.patterns,
      transactions: recurring.transactions,
      rows: monthRows,
    }).charges,
    history,
    historyCompleteSince: historyCompleteSince(accountStarts),
    lastSuccessfulSyncAt: synced.oldest,
    freshestSuccessfulSyncAt: synced.freshest,
    credentialCount: bankTypes.length,
    sync: {
      running: runningSince !== null,
      banksDone: credentialsDone(bankTypes, lastRuns, runningSince),
    },
  });
}
