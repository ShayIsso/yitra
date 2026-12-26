import type { MonthOutlook } from "@/lib/budgets";
import { isUnsyncedReach, israelCalendarDay } from "@/lib/calendar";
import { monthKey } from "@/components/reports/format";
import { forecastView, forecastWording, targetDistance } from "./forecast-view";
import { monthName, type HomeMonth } from "./month";
import type { MonthLoadView } from "./month-load";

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

/**
 * The open month with nothing of it synced: no data day, and no institution's
 * latest sync falls in it. Closed months and first-run states are never it.
 * Rows can't tell, since a bank lists installments ahead (#375).
 */
export function isMonthUnsynced(o: OutlookResponse | null): boolean {
  return o !== null && "dataDay" in o && isUnsyncedReach(o);
}

/** Whether the shown month has synced, as far as home knows yet. */
export type MonthSyncFact = "synced" | "unsynced" | "unknown";

/**
 * The shown month's sync fact, from its outlook read (#375). Unknown while no
 * outlook for that month has arrived, a previous month's included, since the
 * sections can answer first. A failed read with nothing to go on counts as
 * synced: the hero shows the error, and the figures show as before.
 */
export function monthSyncFact(
  load: Pick<MonthLoadView<{ outlook: OutlookResponse }>, "data" | "current" | "failed">,
): MonthSyncFact {
  if (load.current && load.data !== null) {
    return isMonthUnsynced(load.data.outlook) ? "unsynced" : "synced";
  }
  return load.failed ? "synced" : "unknown";
}

/** How a section's data stands against the outlook answer its sync fact comes from. */
export type DataAge = "fresh" | "held" | "failed";

/**
 * Data of the section's own key that was requested under an older generation
 * than the outlook's answer (a sync or a target save, or a first sync driven
 * elsewhere, happened in between) must not meet that answer's fact:
 * - while its re-read is pending it is `held`: the skeleton waits for the
 *   section's own answer;
 * - if its latest read failed it is `failed`: the error and retry, which wins
 *   over `held` so a retry in flight keeps the error card;
 * - otherwise, and always for data not behind the outlook, it is `fresh`:
 *   drawn with the live fact.
 */
export function dataAge(
  outlookGeneration: number | undefined,
  read: Pick<MonthLoadView<unknown>, "current" | "pending" | "failed" | "dataGeneration">,
): DataAge {
  const behind =
    read.current &&
    outlookGeneration !== undefined &&
    read.dataGeneration !== undefined &&
    outlookGeneration > read.dataGeneration;
  if (!behind) return "fresh";
  if (read.failed) return "failed";
  return read.pending ? "held" : "fresh";
}

/** The fact a section draws with: unknown (its skeleton) while its data is held. */
export function sectionFact(fact: MonthSyncFact, age: DataAge): MonthSyncFact {
  return age === "held" ? "unknown" : fact;
}

/** The data a read draws: its key's own, and none when it is `failed` behind the outlook. */
export function drawnData<T>(
  read: Pick<MonthLoadView<T>, "data" | "current">,
  age: DataAge,
): T | null {
  return read.current && age !== "failed" ? read.data : null;
}

/** How home's month figures below the hero draw: held as a skeleton, or shown. */
export type SectionFigures = { kind: "wait" } | { kind: "show"; notSynced: string | null };

/**
 * Held while the sync fact is unknown, so an unsynced month's ₪0 never shows
 * for a moment; shown otherwise, with the not-synced line when it applies.
 */
export function sectionFigures(fact: MonthSyncFact, month: HomeMonth): SectionFigures {
  if (fact === "unknown") return { kind: "wait" };
  return { kind: "show", notSynced: fact === "unsynced" ? notSyncedYetLine(month) : null };
}

/** The one wording for a month nothing of which has synced: the hero's and home's below it. */
export function notSyncedYetLine(month: HomeMonth): string {
  return `עוד לא סונכרנו תנועות מ${monthName(month)}`;
}

export type SpentSoFar = { kind: "spent"; amount: number } | { kind: "unsynced"; text: string };

/**
 * The hero's figure for a month with no target or thin history: spent so far,
 * or, while nothing of the month has synced, the line saying so, since its ₪0
 * (or rows a bank listed ahead) would read as a result (#375).
 */
export function spentSoFar(
  o: OutlookOf<"no-target"> | OutlookOf<"thin-history">,
  month: HomeMonth,
): SpentSoFar {
  return isMonthUnsynced(o)
    ? { kind: "unsynced", text: notSyncedYetLine(month) }
    : { kind: "spent", amount: o.spent };
}

export type ActiveHeadline =
  /** Spent alone is over the target: it has happened. */
  | { kind: "over"; overBy: number }
  /** Only the charges still due take the month over: it hasn't happened yet. */
  | { kind: "heading-over"; overBy: number }
  | { kind: "remaining"; amount: number }
  | { kind: "unsynced" };

/**
 * No figure while the month is unsynced (CONTEXT.md "unsynced", #391) unless
 * it is over target: the overage is the news either way. The pace line under
 * it says why there is none. An overage that has happened leaves out the
 * charges still due, which aren't spent; `dueLine` names them (#442). Figures
 * show whole shekels, so an overage shows at least ₪1, as in `targetDistance`.
 */
export function activeHeadline(o: ActiveOutlook): ActiveHeadline {
  if (o.spentOverBy !== null) return { kind: "over", overBy: Math.max(1, o.spentOverBy) };
  if (o.overBy !== null) return { kind: "heading-over", overBy: Math.max(1, o.overBy) };
  if (isMonthUnsynced(o)) return { kind: "unsynced" };
  return { kind: "remaining", amount: o.remaining };
}

/** Charges the due line names before the rest fold into "and N more". */
const DUE_LINE_NAMES = 2;

export type DueLineCharge = {
  id: string;
  name: string;
  amount: number;
  status: "due" | "late" | "awaiting-category";
};

export type DueLine = {
  /** Whether the overage above counts the charges, or leaves them out. */
  included: boolean;
  total: number;
  /** Late ones first, then the largest; `more` counts the rest. */
  charges: DueLineCharge[];
  more: number;
};

/**
 * The charges still due, named under an overage (#442): one paid under a
 * descriptor its series doesn't recognise stays due, and only its name lets
 * the user see that.
 */
export function dueLine(o: ActiveOutlook): DueLine | null {
  const { kind } = activeHeadline(o);
  if ((kind !== "over" && kind !== "heading-over") || o.dueCharges.length === 0) return null;
  const ranked = [...o.dueCharges].sort(
    (a, b) => Number(b.late) - Number(a.late) || b.amount - a.amount,
  );
  return {
    included: kind === "heading-over",
    total: o.dueRecurring,
    charges: ranked.slice(0, DUE_LINE_NAMES).map((c) => ({
      id: c.id,
      name: c.name,
      amount: c.amount,
      status: c.awaitingCategory ? "awaiting-category" : c.late ? "late" : "due",
    })),
    more: Math.max(0, ranked.length - DUE_LINE_NAMES),
  };
}

export type PaceLine =
  | { kind: "over" }
  | { kind: "heading-over" }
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
  if (o.overBy !== null) return { kind: o.spentOverBy !== null ? "over" : "heading-over" };
  if (o.dataDay === null) {
    const text = o.anySyncedThisMonth
      ? `חלק מהחשבונות עוד לא סונכרנו מ${monthName(month)}`
      : notSyncedYetLine(month);
    return { kind: "unsynced", text };
  }
  return { kind: "per-day", perDay: o.perDay, daysLeft: o.daysLeft };
}

export type ProjectedOverLine = {
  /** What the figure leaves out: shown at every width. */
  excludes: string;
  /** The forecast's basis phrase and month-end distance, as it states them (`forecast-view.ts`). */
  basis: string;
  amount: number;
  words: string;
};

/**
 * The line under the remaining figure when the forecast lands the month over
 * the target (#378): the figure leaves out variable spending still to come,
 * which the forecast counts, so the two don't read as opposite verdicts. Only
 * under a remaining figure: over target the overage is the news, and an
 * unsynced month has no figure to qualify. Keyed on the forecast's own
 * distance, so the line shows exactly when the forecast says "over".
 */
export function projectedOverLine(o: ActiveOutlook, month: HomeMonth): ProjectedOverLine | null {
  if (activeHeadline(o).kind !== "remaining") return null;
  const view = forecastView(o, month);
  if (view === null) return null;
  const distance = targetDistance(view);
  if (distance.side !== "over") return null;
  return {
    excludes: "לא כולל הוצאות שוטפות שעוד יבואו",
    basis: forecastWording(view).basisPhrase,
    amount: distance.amount,
    words: distance.words,
  };
}

export type EquationTerm =
  | { term: "target" | "spent" | "remaining"; amount: number }
  | { term: "spent" | "remaining"; unsynced: true }
  | { term: "due"; amount: number; count: number; late: number };

/**
 * יעד − יצא − קבועים = נשאר, exactly as the outlook computed it. Spent and
 * remaining have no figure when the headline has none. Once spent is over the
 * target it is יעד − יצא = נשאר, so it ends at the headline's overage (#442).
 */
export function equationTerms(o: ActiveOutlook): EquationTerm[] {
  const headline = activeHeadline(o);
  if (headline.kind === "over") {
    return [
      { term: "target", amount: o.target },
      { term: "spent", amount: o.spent },
      { term: "remaining", amount: -headline.overBy },
    ];
  }
  const unsynced = headline.kind === "unsynced";
  return [
    { term: "target", amount: o.target },
    unsynced ? { term: "spent", unsynced: true } : { term: "spent", amount: o.spent },
    {
      term: "due",
      amount: o.dueRecurring,
      count: o.dueCharges.length,
      late: o.dueCharges.filter((c) => c.late).length,
    },
    unsynced
      ? { term: "remaining", unsynced: true }
      : {
          term: "remaining",
          amount: headline.kind === "heading-over" ? -headline.overBy : o.remaining,
        },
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
