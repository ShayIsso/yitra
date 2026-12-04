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
  return israelCalendarDay(oldestSync) > lastDay;
}
