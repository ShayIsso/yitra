import { dayAtUtcMidnight, israelCalendarDay, type SyncDay } from "@/lib/calendar";

/**
 * Months of evidence read back from the window's anchor: enough for a
 * quarterly series to show three charges, and an annual one its last.
 */
const EVIDENCE_MONTHS = 18;

/**
 * Where a liveness read anchors its evidence window: the day `silence` ends
 * (#401). On a stale sync the window must not slide forward with today while
 * the data stands still, or an annual series' last charge falls out of it and
 * the series reads as dormant only because of days nobody has synced. With no
 * successful sync, or one today, it is `now` itself, so the window is exactly
 * the one read before #401.
 */
export function evidenceAsOf(now: Date, syncDay: SyncDay | null): Date {
  if (syncDay === null || syncDay.israelDay >= israelCalendarDay(now)) return now;
  return dayAtUtcMidnight(syncDay.israelDay);
}

/** The first day (YYYY-MM-DD) of the evidence window anchored at `asOf`. */
export function evidenceSince(asOf: Date): string {
  // Local-time month arithmetic, as the read always did: UTC arithmetic would
  // move a synced-today window by a day near midnight.
  const cutoff = new Date(asOf);
  cutoff.setMonth(cutoff.getMonth() - EVIDENCE_MONTHS);
  return cutoff.toISOString().slice(0, 10);
}
