import type { MonthOutlook } from "@/lib/budgets";
import { israelCalendarDay } from "@/lib/calendar";
import { monthKey } from "@/components/reports/format";
import { monthName, type HomeMonth } from "./month";

/**
 * The month outlook as `/api/month-outlook` sends it: dates arrive as ISO
 * strings. The hero renders these figures and never recomputes money; the
 * helpers here only pick and arrange returned fields.
 */
type Jsonified<T> = T extends unknown
  ? { [K in keyof T]: T[K] extends Date ? string : T[K] }
  : never;

export type OutlookResponse = Jsonified<MonthOutlook>;
export type OutlookOf<S extends OutlookResponse["state"]> = Extract<OutlookResponse, { state: S }>;
export type ActiveOutlook = OutlookOf<"active">;
export type ClosedOutlook = OutlookOf<"closed">;

/** When the figures were synced and whether that is stale; none before a first success. */
export function syncedAsOf(o: OutlookResponse | null): { asOf: string | null; stale: boolean } {
  return o !== null && "asOf" in o
    ? { asOf: o.asOf, stale: o.stale }
    : { asOf: null, stale: false };
}

export type ClosedVerdict = {
  balance: "surplus" | "deficit" | "even" | "empty";
  /** How far income and expenses ended apart: the net's size, its sign told in words. */
  by: number;
  target: null | { over: number } | { within: number };
};

/** The closed month's one-sentence verdict, in parts the hero puts into words. */
export function closedVerdict(o: ClosedOutlook): ClosedVerdict {
  const balance =
    o.income === 0 && o.expenses === 0
      ? "empty"
      : o.net > 0
        ? "surplus"
        : o.net < 0
          ? "deficit"
          : "even";
  const target =
    o.target === null ? null : o.overBy !== null ? { over: o.overBy } : { within: o.target };
  // A display magnitude, not a total: the sign is told in words (`balance`).
  return { balance, by: Math.abs(o.net), target };
}

export type PaceLine =
  | { kind: "over" }
  | { kind: "unsynced"; text: string }
  | { kind: "per-day"; perDay: number; daysLeft: number };

/**
 * The line under the hero's figure. With no data day the oldest institution's
 * sync predates the month, so a per-day figure would treat its passed days as
 * free: the line says so instead (#365), naming a partial month when a
 * fresher institution has synced it (#373). Over target, the overage is the
 * news either way.
 */
export function paceLine(o: ActiveOutlook, month: HomeMonth): PaceLine {
  if (o.overBy !== null) return { kind: "over" };
  if (o.dataDay === null) {
    const text = o.anySyncedThisMonth
      ? `חלק מהחשבונות עוד לא סונכרנו מ${monthName(month)}`
      : `עוד לא סונכרנו תנועות מ${monthName(month)}`;
    return { kind: "unsynced", text };
  }
  return { kind: "per-day", perDay: o.perDay, daysLeft: o.daysLeft };
}

export type EquationTerm =
  | { term: "target" | "spent" | "remaining"; amount: number }
  | { term: "due"; amount: number; count: number; late: number };

/** יעד − יצא − קבועים = נשאר, exactly as the outlook computed it. */
export function equationTerms(o: ActiveOutlook): EquationTerm[] {
  return [
    { term: "target", amount: o.target },
    { term: "spent", amount: o.spent },
    {
      term: "due",
      amount: o.dueRecurring,
      count: o.dueCharges.length,
      late: o.dueCharges.filter((c) => c.late).length,
    },
    { term: "remaining", amount: o.remaining },
  ];
}

/**
 * The closed month's "may be incomplete" line (#380), or null. Whether it
 * shows is the outlook's verdict; the "as of" line right under it names the
 * sync's date. A sync before the month began may be missing any of it, not
 * just its last days.
 */
export function closedNote(o: ClosedOutlook, month: HomeMonth): string | null {
  if (!o.mayBeIncomplete) return null;
  const name = monthName(month);
  const syncedBeforeMonth = israelCalendarDay(new Date(o.asOf)).slice(0, 7) < monthKey(month);
  return syncedBeforeMonth ? `ייתכן שחסרות תנועות מ${name}` : `ייתכן שחסרות תנועות מסוף ${name}`;
}
