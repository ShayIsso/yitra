/**
 * The home screen's calendar day (CONTEXT.md "home calendar day"): the date in
 * Israel, where the owner and the banks are. Pure and dependency-free so route
 * handlers and pure cores share it. A UTC day would still be yesterday for the
 * first two or three hours of each local day, and on the 1st would refuse the
 * month that just began.
 */
const israelDay = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Jerusalem",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** YYYY-MM-DD of `now` in Asia/Jerusalem. */
export function israelCalendarDay(now: Date): string {
  return israelDay.format(now);
}

/**
 * A YYYY-MM-DD calendar day as a Date at UTC midnight: the form day-floor
 * arithmetic on evidence dates takes (recurring projection, ADR-0012).
 */
export function dayAtUtcMidnight(day: string): Date {
  return new Date(`${day}T00:00:00.000Z`);
}

/**
 * `israelCalendarDay(now)` at UTC midnight: the "today" for that arithmetic.
 * The raw instant would floor onto the UTC day instead.
 */
export function israelDayAtUtcMidnight(now: Date): Date {
  return dayAtUtcMidnight(israelCalendarDay(now));
}

/**
 * How far the data reaches: the Israel calendar day of the oldest of the
 * connected institutions' latest successful syncs (the month outlook's "as
 * of"). Silence is measured up to it and lateness needs it (CONTEXT.md
 * "silence", "recurring due this month"). An object rather than a day string
 * or a Date, so it can't be passed for today nor today for it (#401).
 */
export type SyncDay = { readonly israelDay: string };

/** The one conversion of the oldest successful sync to its `SyncDay`; null with none. */
export function syncDayOf(oldestSync: Date): SyncDay;
export function syncDayOf(oldestSync: Date | null): SyncDay | null;
export function syncDayOf(oldestSync: Date | null): SyncDay | null {
  return oldestSync === null ? null : { israelDay: israelCalendarDay(oldestSync) };
}

/**
 * The month's `data day` (CONTEXT.md "month outlook"): the day of `month` the
 * sync day reaches, capped at `today` (a clock ahead of ours) and at the
 * month's last day; null when the sync predates the month's first day, or
 * there is none. Days after it are unknown, not zero-spend. The one reading
 * of it: never restate it.
 */
export function monthDataDay(
  month: { year: number; month: number },
  today: string,
  syncDay: SyncDay | null,
): number | null {
  if (syncDay === null) return null;
  const reached = syncDay.israelDay < today ? syncDay.israelDay : today;
  const first = `${month.year}-${String(month.month).padStart(2, "0")}-01`;
  if (reached < first) return null;
  const lastDay = new Date(Date.UTC(month.year, month.month, 0)).getUTCDate();
  return reached.slice(0, 7) === first.slice(0, 7) ? Number(reached.slice(8, 10)) : lastDay;
}

/**
 * Whether every connected institution has synced after `month` ended: the
 * Israel calendar day of `oldestSync`, the oldest of their latest successful
 * syncs (the month outlook's "as of"), falls after the month's last day. Until
 * then a month's last days, and rows that post late, may still be missing.
 * False with no successful sync. The one test for it (CONTEXT.md "fully
 * synced"): never restate it.
 */
export function monthFullySynced(
  oldestSync: Date | null,
  month: { year: number; month: number },
): boolean {
  if (oldestSync === null) return false;
  const lastDay = new Date(Date.UTC(month.year, month.month, 0)).toISOString().slice(0, 10);
  return syncDayOf(oldestSync).israelDay > lastDay;
}

/** How far an open month's data reaches (CONTEXT.md "month outlook"): the outlook's own read of it. */
export type MonthDataReach = {
  /** The month's data day; null when the oldest sync predates the month. */
  dataDay: number | null;
  /**
   * Whether some connected institution's latest successful sync falls in the
   * month, on the home calendar day. Without a data day this tells "nothing
   * synced" from a fresher institution already in; rows can't, since a bank
   * lists installments ahead.
   */
  anySyncedThisMonth: boolean;
};

/** The one reading of an open month's reach, for the month outlook and every reader of its sync fact. */
export function monthDataReach(
  month: { year: number; month: number },
  today: string,
  oldestSync: Date,
  freshestSync: Date | null,
): MonthDataReach {
  const first = `${month.year}-${String(month.month).padStart(2, "0")}-01`;
  return {
    dataDay: monthDataDay(month, today, syncDayOf(oldestSync)),
    anySyncedThisMonth: freshestSync !== null && israelCalendarDay(freshestSync) >= first,
  };
}

/**
 * The open month with nothing of it synced (CONTEXT.md "month outlook",
 * "unsynced"): no data day, and no institution's latest sync falls in it.
 * Closed months and first-run states have no reach and are never it.
 */
export function isUnsyncedReach(reach: MonthDataReach): boolean {
  return reach.dataDay === null && !reach.anySyncedThisMonth;
}
