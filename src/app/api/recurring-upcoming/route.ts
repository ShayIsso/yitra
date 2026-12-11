import { NextResponse } from "next/server";
import { getOldestSuccessfulSyncDay, getRecurringDueThisMonth } from "@/lib/budgets";
import { israelCalendarDay } from "@/lib/calendar";

/**
 * The home upcoming-charges section (#353), on the home calendar day: the
 * recurring charges still due this month, exactly the month outlook's, and
 * the other live series' next charges within ADR-0012's 31-day horizon. Both
 * come from the one "due this month" rule, judged on liveness evidence, never
 * on the stored `next_expected_date`. `today` is the day it judged them on
 * (see `upcomingGroups`).
 */
export async function GET() {
  const now = new Date();
  const { due, later } = await getRecurringDueThisMonth(now, await getOldestSuccessfulSyncDay());
  return NextResponse.json({ today: israelCalendarDay(now), thisMonth: due, later });
}
