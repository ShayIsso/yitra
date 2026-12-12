/**
 * Gathers `monthOutlook`'s inputs behind a store (ADR-0007) and calls the pure
 * core. Rows are read one calendar month at a time through analytics' single
 * month query, the window every Dashboard and budget figure uses, so the
 * outlook's spend agrees with them.
 */
import { historyCompleteSince, type AccountHistoryStart } from "@/lib/analytics/history-coverage";
import { syncDayOf } from "@/lib/calendar";
import {
  evidenceAsOf,
  type DetectionTransaction,
  type PersistedRecurringPattern,
} from "@/lib/recurring-detection";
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
import { readSuccessfulSyncs, type SuccessfulSyncStore } from "./successful-syncs";

/** Prior months read for the usual month; it averages at most the latest three complete ones. */
const HISTORY_MONTHS = 12;

export type MonthOutlookStore = SuccessfulSyncStore & {
  /** Every transaction dated in the calendar month. */
  loadMonth(month: YearMonth): Promise<OutlookRow[]>;
  /** Each bank account's earliest stored transaction (YYYY-MM-DD), with its credential. */
  accountHistoryStarts(): Promise<AccountHistoryStart[]>;
  expenseTarget(): Promise<number | null>;
  /**
   * Non-canceled series and the evidence that judges their liveness (ADR-0012,
   * `readDetectionEvidence`), its window anchored at `asOf` (`evidenceAsOf`).
   */
  recurring(asOf: Date): Promise<{
    patterns: PersistedRecurringPattern[];
    transactions: DetectionTransaction[];
  }>;
  /** The latest run per institution, any status. */
  lastRunPerBank(): Promise<SyncRunSummary[]>;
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
  const pendingSyncs = readSuccessfulSyncs(store);
  const pendingSyncDay = pendingSyncs.then((s) => syncDayOf(s.oldest));
  const [monthRows, priorRows, accountStarts, target, recurring, lastRuns, synced, syncDay] =
    await Promise.all([
      store.loadMonth(month),
      Promise.all(priorMonths.map((m) => store.loadMonth(m))),
      store.accountHistoryStarts(),
      store.expenseTarget(),
      pendingSyncDay.then((day) => store.recurring(evidenceAsOf(clock.now, day))),
      store.lastRunPerBank(),
      pendingSyncs,
      pendingSyncDay,
    ]);
  const { connected, runningSince } = synced;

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
    reversalEvidence: recurring.transactions,
    recurring: recurringDueThisMonth({
      month,
      today: clock.today,
      syncDay,
      patterns: recurring.patterns,
      transactions: recurring.transactions,
      rows: monthRows,
    }).charges,
    history,
    historyCompleteSince: historyCompleteSince(accountStarts),
    lastSuccessfulSyncAt: synced.oldest,
    freshestSuccessfulSyncAt: synced.freshest,
    credentialCount: connected.length,
    sync: {
      running: runningSince !== null,
      banksDone: credentialsDone(connected, lastRuns, runningSince),
    },
  });
}
