import { NextResponse } from "next/server";
import { getRecurringDueThisMonth } from "@/lib/budgets";

/**
 * The home upcoming-charges section (#353), on the home calendar day: the
 * recurring charges still due this month, exactly the month outlook's, and
 * the other live series' next charges within ADR-0012's 31-day horizon. Both
 * come from the one "due this month" rule, judged on liveness evidence, never
 * on the stored `next_expected_date`.
 */
export async function GET() {
  const { due, later } = await getRecurringDueThisMonth(new Date());
  return NextResponse.json({ thisMonth: due, later });
}
