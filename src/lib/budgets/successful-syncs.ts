/**
 * The one read of how far the connected institutions have synced: the month
 * outlook's "as of" and, through `monthFullySynced`, the goal ladder's test of
 * whether the last ended month is complete (CONTEXT.md "fully synced"). Both
 * read it here; never restate it.
 */
import { isBankType } from "@/lib/bank-registry";

export type SuccessfulSyncStore = {
  /** Institution id of every stored credential, retired institutions included. */
  credentialBankTypes(): Promise<string[]>;
  /** Per institution, when its latest run that finished successfully finished. */
  lastRecordedSuccessPerBank(): Promise<{ bank: string; finishedAt: Date }[]>;
  /** When the install's first successful run finished, or null when none has. */
  firstRecordedSuccessAt(): Promise<Date | null>;
  /** When the in-progress sync run began, or null when none is running. */
  syncRunningSince(): Promise<Date | null>;
};

export type SuccessfulSyncs = {
  /** Connected institutions: the stored credentials' ids the registry still knows. */
  connected: string[];
  runningSince: Date | null;
  /** The oldest of the connected institutions' latest successful syncs. */
  oldest: Date | null;
  freshest: Date | null;
};

/**
 * The data is complete up to the OLDEST, the same worst-case reading the
 * freshness pill takes — one freshly synced bank must not hide another's old
 * data. A connected institution that has never succeeded has no latest
 * success, so it does not hold the oldest back. Both null throughout the first
 * run (no success predates it), so the home screen keeps showing that run's
 * progress instead of one bank's partial month.
 */
function latestSuccesses(
  successes: { bank: string; finishedAt: Date }[],
  connected: string[],
  firstSuccess: Date | null,
  runningSince: Date | null,
): { oldest: Date | null; freshest: Date | null } {
  const none = { oldest: null, freshest: null };
  if (firstSuccess === null) return none;
  if (runningSince !== null && firstSuccess.getTime() >= runningSince.getTime()) return none;
  const current = new Set(connected);
  const times = successes.filter((s) => current.has(s.bank)).map((s) => s.finishedAt.getTime());
  if (times.length === 0) return none;
  return { oldest: new Date(Math.min(...times)), freshest: new Date(Math.max(...times)) };
}

export async function readSuccessfulSyncs(store: SuccessfulSyncStore): Promise<SuccessfulSyncs> {
  const [stored, successes, firstSuccess, runningSince] = await Promise.all([
    store.credentialBankTypes(),
    store.lastRecordedSuccessPerBank(),
    store.firstRecordedSuccessAt(),
    store.syncRunningSince(),
  ]);

  // ADR-0013 §4: a stored id the registry no longer knows cannot sync, so it
  // is not connected: it neither counts as a bank nor holds the data stale.
  const connected = stored.filter(isBankType);

  return {
    connected,
    runningSince,
    ...latestSuccesses(successes, connected, firstSuccess, runningSince),
  };
}
