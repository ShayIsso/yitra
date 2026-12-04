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
 * Whether every connected institution has synced after `month` ended: the
 * Israel calendar day of `oldestSync`, the oldest of their latest successful
 * syncs (the month outlook's "as of"), falls after the month's last day. Until
 * then a month's last days, and rows that post late, may still be missing.
 * False with no successful sync. The closed month's "may be incomplete" note
 * and the goal pace verdict share this one test.
 */
export function monthFullySynced(
  oldestSync: Date | null,
  month: { year: number; month: number },
): boolean {
  if (oldestSync === null) return false;
  const lastDay = new Date(Date.UTC(month.year, month.month, 0)).toISOString().slice(0, 10);
  return israelCalendarDay(oldestSync) > lastDay;
}
