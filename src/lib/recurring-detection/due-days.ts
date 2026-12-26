import { monthDateRange } from "@/lib/analytics/month-window";
import type { Cadence } from "./types";

const CADENCE_MONTHS: Record<Cadence, number> = { monthly: 1, quarterly: 3, annual: 12 };

/**
 * `isoDate` plus whole calendar months, the day clamped to the target month's
 * length. A month's last day goes to the target month's last day: it may
 * itself be a clamped day (Jan 31 → Feb 28), and carrying the 28 forward would
 * read a month-end biller late on Mar 29 (#383). Only the date given is read,
 * never an anchor day from earlier charges: #381 chose this narrow form.
 */
function addCalendarMonths(isoDate: string, months: number): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  const index = y * 12 + (m - 1) + months;
  const { to } = monthDateRange(Math.floor(index / 12), (index % 12) + 1);
  if (isoDate === monthDateRange(y, m).to) return to;
  const day = Math.min(d, Number(to.slice(8, 10)));
  return `${to.slice(0, 8)}${String(day).padStart(2, "0")}`;
}

/** The calendar due date `cycles` cadences after a charge (CONTEXT.md "recurring due this month"). */
export function calendarDueDate(charge: string, cadence: Cadence, cycles = 1): string {
  return addCalendarMonths(charge, CADENCE_MONTHS[cadence] * cycles);
}

/**
 * The due day a payment made on `paidOn` settles, for a series whose last
 * charge was on `lastCharge`: the latest one it wasn't made before, else the
 * first missing one, paid ahead. A charge that `bounced` since is missing on
 * its own day. Of two missing charges it so takes the earlier rather than one
 * not due yet when it was made: a wrong guess leaves a late notice standing,
 * never hides a bill.
 */
export function settledDueDate(
  lastCharge: string,
  cadence: Cadence,
  paidOn: string,
  bounced: readonly string[] = [],
): string {
  const missing = [calendarDueDate(lastCharge, cadence), ...bounced];
  for (let cycles = 2; ; cycles++) {
    const due = calendarDueDate(lastCharge, cadence, cycles);
    if (due > paidOn) break;
    missing.push(due);
  }
  missing.sort();
  return missing.findLast((due) => due <= paidOn) ?? missing[0];
}
