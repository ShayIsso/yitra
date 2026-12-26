/**
 * The one owner of "due this month" (CONTEXT.md "recurring due this month",
 * #353): whether a live recurring series is due in a month, on which day, and
 * whether it is late. The month outlook, the recurring insight and the home
 * upcoming-charges section all read it from here; none restates it, so their
 * figures agree by construction.
 *
 * Server-only: it reads the analytics and recurring-detection indexes, which
 * pull the DB client. Client code may import its types, never its values.
 */
import {
  excludeSettlementLumps,
  monthDateRange,
  outflowContribution,
  toAgorot,
} from "@/lib/analytics";
import {
  DEFAULT_HORIZON_DAYS,
  projectSeriesFrom,
  calendarDueDate,
  chargeDay,
  isLinkedPayment,
  reversalCreditsAsOf,
  seriesView,
  type Cadence,
  type DetectionTransaction,
  type PersistedRecurringPattern,
} from "@/lib/recurring-detection";
import { dayAtUtcMidnight, type SyncDay } from "@/lib/calendar";
import { countedRows, countsAsSpend, spendRowIds, type OutlookRow } from "./outlook-rows";
import type { YearMonth } from "./pace";

/** One live recurring series' charge for the month (CONTEXT.md "projected charge"). */
export type OutlookRecurringCharge = {
  id: string;
  /** What to call it on screen: the user-set name, else the merchant. Never a match key. */
  name: string;
  /** Expected charge, positive shekels. */
  amount: number;
  /** YYYY-MM-DD: the calendar due date, or the day the bank lists it this month. */
  expectedDate: string;
  /** Posted as this month's charge, through a row that counts as spend. */
  arrived: boolean;
  /**
   * Ids of the spend rows the series posted through: the month's, or a linked
   * one paid in another month (#446), which the month's rows don't hold. A series whose
   * every posting is a `reversed posting` has not arrived, whatever `arrived`
   * says. Absent: `arrived` is taken as given.
   */
  postingIds?: readonly string[];
  /** Those of `postingIds` the user linked (CONTEXT.md "paid another way"). */
  linkedPostingIds?: readonly string[];
  /**
   * The month's spend rows the user linked as another month's charge (#446):
   * in spent, but no arrival of this charge.
   */
  otherCyclePostingIds?: readonly string[];
  /**
   * Posted this month, but as a row spent doesn't count yet (uncategorized):
   * still due, never late — the bill came, it just isn't categorized.
   */
  awaitingCategory: boolean;
  cadence: Cadence;
};

/** A recurring charge once its arrival has been judged. */
export type JudgedRecurringCharge = Omit<
  OutlookRecurringCharge,
  "postingIds" | "linkedPostingIds" | "otherCyclePostingIds"
>;

export type DueRecurringCharge = JudgedRecurringCharge & {
  /** Its expected date has passed, synced data covers it, and it hasn't posted: owed any day. */
  late: boolean;
};

const MS_PER_DAY = 86_400_000;

const isoOf = (date: Date): string => date.toISOString().slice(0, 10);

/**
 * The verdict half of the rule: arrival judged against `rows`, then which
 * charges are still due in the month ending `monthEnd` and which of those are
 * late on `today`. The month outlook judges its charges here twice: as of
 * today, and as of the data day for its projection.
 *
 * `reversed` is the reversal view as of the day judged. Both callers hand the
 * one view over the recurring evidence ({@link monthReversalsAsOf}), so the
 * hero and the due list pair alike; `rows` only weigh what the arrived
 * postings hold.
 *
 * Late needs `oldestSyncDay` too: only data that covers a due date can say the
 * charge missed it (CONTEXT.md "recurring due this month", #400).
 *
 * `arrivedInSpent` is what the arrived charges put in spent, the amount the
 * outlook's pace takes out of it. A series with no reversed posting counts its
 * whole amount; one that arrived beside a reversed posting counts at most what
 * its unreversed postings hold, so a reversal never zeroes the pace. A linked
 * payment counts at what it really held: no band ties it to the expected
 * amount, and what it paid beyond that is no daily rate either (#444). So does
 * one that settled another month's charge, whether this one arrived or not.
 */
export function judgeRecurring(
  charges: readonly OutlookRecurringCharge[],
  rows: readonly OutlookRow[],
  monthEnd: string,
  today: string,
  oldestSyncDay: string | null,
  reversed: ReadonlySet<string>,
): { arrived: JudgedRecurringCharge[]; due: DueRecurringCharge[]; arrivedInSpent: number } {
  const outflowById = new Map(rows.map((r) => [r.id, outflowContribution(r.chargedAmount)]));
  let arrivedInSpent = 0;
  const heldBy = (ids: readonly string[]) =>
    ids.reduce((sum, id) => sum + (outflowById.get(id) ?? 0), 0);
  const judged = charges.map((input) => {
    const { postingIds = [], linkedPostingIds = [], otherCyclePostingIds = [], ...charge } = input;
    arrivedInSpent += heldBy(otherCyclePostingIds.filter((id) => !reversed.has(id)));
    if (!charge.arrived) return charge;
    const standing = postingIds.filter((id) => !reversed.has(id));
    if (postingIds.length > 0 && standing.length === 0) return { ...charge, arrived: false };
    const linked = standing.filter((id) => linkedPostingIds.includes(id));
    const own = standing.filter((id) => !linkedPostingIds.includes(id));
    arrivedInSpent += heldBy(linked);
    if (standing.length === postingIds.length) {
      if (own.length > 0 || linked.length === 0) arrivedInSpent += charge.amount;
    } else {
      arrivedInSpent += Math.min(charge.amount, heldBy(own));
    }
    return charge;
  });
  return {
    arrived: judged.filter((c) => c.arrived),
    due: judged
      .filter((c) => !c.arrived && c.expectedDate <= monthEnd)
      .map((c) => ({
        ...c,
        late:
          !c.awaitingCategory &&
          c.expectedDate < today &&
          oldestSyncDay !== null &&
          c.expectedDate < oldestSyncDay,
      })),
    arrivedInSpent,
  };
}

/** What a set of recurring charges adds up to, to the agora: the one subtotal every surface shows. */
export function recurringTotal(charges: readonly { amount: number }[]): number {
  return toAgorot(charges.reduce((sum, c) => sum + c.amount, 0));
}

export type RecurringDueInput = {
  month: YearMonth;
  /** YYYY-MM-DD, the `home calendar day`. */
  today: string;
  /**
   * How far the data reaches (`getOldestSuccessfulSyncDay`, the month
   * outlook's "as of"); null with no successful sync. Lateness needs it, and
   * liveness measures silence up to it (#400, #401).
   */
  syncDay: SyncDay | null;
  patterns: readonly PersistedRecurringPattern[];
  /** The recurring store's evidence read (debits and reversing credits), any months. */
  transactions: readonly DetectionTransaction[];
  /** Every stored row dated inside `month`. */
  rows: readonly OutlookRow[];
};

/** A recurring charge as the home surfaces list it. */
export type RecurringListedCharge = {
  id: string;
  /** The immutable match key. */
  merchant: string;
  /** User-set name; the UI prefers it over `merchant`. */
  displayName: string | null;
  cadence: Cadence;
  /** Expected charge, positive shekels to the agora. */
  amount: number;
  /** YYYY-MM-DD. */
  date: string;
  late: boolean;
  awaitingCategory: boolean;
};

export type RecurringGroup = { charges: RecurringListedCharge[]; total: number };

export type RecurringDueThisMonth = {
  /** Every live, active series' charge for the month: the month outlook's recurring input. */
  charges: OutlookRecurringCharge[];
  /** Still due this month, earliest first (late ones lead): the outlook's due charges. */
  due: RecurringGroup;
  /** Every other live series charging within the horizon, earliest first; never this month. */
  later: RecurringGroup;
};

type SeriesMonth = {
  pattern: PersistedRecurringPattern;
  charge: OutlookRecurringCharge;
  /**
   * YYYY-MM-DD of the series' next charge after this month's, for "later": the
   * day the bank already lists it, when it does (#416).
   */
  next: string;
};

/**
 * Each live, active series' charge for the month. Liveness is ADR-0012's
 * evidence verdict, silence measured up to the sync day (#401), reversals on
 * the home calendar day. Liveness evidence stops at the month's end: rows the
 * bank already lists for later months (installments) would otherwise make a
 * series' latest charge next month's and hide this month's. The reversal view
 * reads all the evidence, so a credit after a past month's end still reverses
 * its posting (#413), and so does the series' postings read, whose month
 * part is the same either way and whose first charge after the month, one the
 * bank already lists, dates "later" (#416).
 *
 * A series' latest charge this month decides it: dated after today, the bank
 * lists it ahead and it is due that day; up to today, it has arrived when it
 * counts as spend and is otherwise awaiting a category. Its spend rows this
 * month through today, as the matcher hands them on (CONTEXT.md `series
 * charge`), go along as its postings, so the verdict can tell a `reversed
 * posting` from an arrival. With no charge this month it
 * is due on its calendar due date (CONTEXT.md, `calendarDueDate`): the last
 * charge plus the cadence in calendar months. ADR-0012's
 * day-interval projection drifts across month ends (a charge on Jan 31
 * projects to Mar 2, one on the 1st of a 31-day month onto the 31st), so it
 * only dates a charge beyond the month, and only when the bank doesn't already
 * list that charge: a listed one is due on its own day (#416).
 *
 * A charge paid another way belongs to the month of the due day it settles
 * (`chargeDay`, #446), wherever its row is. Its row may so be outside
 * `input.rows`: it counts as spend by the same test, read off the evidence.
 */
function seriesMonths(input: RecurringDueInput): SeriesMonth[] {
  const { month, today } = input;
  const { from, to } = monthDateRange(month.year, month.month);
  const inRange = (day: string) => day >= from && day <= to;
  const spendIds = spendRowIds(input.rows);
  const isSpend = (t: DetectionTransaction) =>
    inRange(t.date) ? spendIds.has(t.id) : countsAsSpend(t);
  const view = seriesView(input.transactions, dayAtUtcMidnight(today));
  const projections = projectSeriesFrom(input.patterns, view, input.syncDay, to);
  const series: SeriesMonth[] = [];

  input.patterns.forEach((pattern, i) => {
    const { isLive, evidence: seen } = projections[i];
    if (pattern.status !== "active" || !isLive || !seen) return;

    // The month's postings reversed as of today go on beside its charges:
    // `judgeRecurring` judges reversal as of the day its caller gives, and the
    // outlook's projection must still see one reversed after its data day as
    // an arrival (#373).
    const postings = view.postings(pattern);
    const inMonth = postings.withReversed.filter((t) => inRange(chargeDay(t)));
    const latest = inMonth.at(-1);
    const listedAfterMonth = postings.charges.find((t) => t.date > to && t.date > today);
    const calendarNext = calendarDueDate(isoOf(seen.lastChargeDay), pattern.cadence);
    const paidAhead = postings.charges.findLast((t) => isLinkedPayment(t) && chargeDay(t) > to);
    const projected = isoOf(seen.projectedDate);
    const base = {
      id: pattern.id,
      name: pattern.displayName ?? pattern.merchant,
      amount: toAgorot(seen.observedAmount),
      cadence: pattern.cadence,
      otherCyclePostingIds: postings.withReversed
        .filter(
          (t) => isLinkedPayment(t) && inRange(t.date) && !inRange(chargeDay(t)) && isSpend(t),
        )
        .map((t) => t.id),
    };

    let charge: OutlookRecurringCharge;
    if (latest === undefined) {
      charge = {
        ...base,
        expectedDate: calendarNext,
        arrived: false,
        awaitingCategory: false,
        postingIds: [],
      };
    } else {
      const spendPostings = inMonth.filter((t) => t.date <= today && isSpend(t));
      const posted = latest.date <= today;
      const latestIsSpend = spendPostings.some(
        (t) => t.date === latest.date && chargeDay(t) === chargeDay(latest),
      );
      charge = {
        ...base,
        expectedDate: chargeDay(latest),
        arrived: posted && latestIsSpend,
        awaitingCategory: posted && !latestIsSpend,
        postingIds: spendPostings.map((t) => t.id),
        linkedPostingIds: spendPostings.filter(isLinkedPayment).map((t) => t.id),
      };
    }
    const next =
      listedAfterMonth?.date ??
      (paidAhead
        ? calendarDueDate(chargeDay(paidAhead), pattern.cadence)
        : projected > to
          ? projected
          : calendarNext);
    series.push({ pattern, charge, next });
  });
  return series;
}

const byDate = (a: RecurringListedCharge, b: RecurringListedCharge) => a.date.localeCompare(b.date);

function group(charges: RecurringListedCharge[]): RecurringGroup {
  const sorted = [...charges].sort(byDate);
  return { charges: sorted, total: recurringTotal(sorted) };
}

/**
 * The reversal view the due rule and the month outlook judge arrivals on, as
 * of `day`: every evidence row pairs, before the month and after it (#413,
 * #412), except a flagged settlement lump dated by `monthEnd`, which the
 * month's counted rows never hold. A lump dated after the month pairs, as it
 * did before #412 (CONTEXT.md "reversed posting"). Each reversed posting's id,
 * mapped to its credit's.
 */
export function monthReversalsAsOf(
  evidence: readonly DetectionTransaction[],
  day: string,
  monthEnd: string,
): Map<string, string> {
  const throughMonth = excludeSettlementLumps(evidence.filter((t) => t.date <= monthEnd));
  return reversalCreditsAsOf([...throughMonth, ...evidence.filter((t) => t.date > monthEnd)], day);
}

/**
 * The rule, whole: each live series' charge for the month, which of them are
 * still due in it (on which day, late or not), and the other live series'
 * next charges within `horizonDays` of today (ADR-0012's 31-day horizon). A
 * series is in at most one group, and "later" never dates a charge inside the
 * month: an arrived series' next cycle is next month's.
 */
export function recurringDueThisMonth(
  input: RecurringDueInput,
  horizonDays: number = DEFAULT_HORIZON_DAYS,
): RecurringDueThisMonth {
  const { month, today } = input;
  const { to: monthEnd } = monthDateRange(month.year, month.month);
  // The series' charges come from detection's own view (lumps pair there), the
  // arrival verdict from the month readers' (CONTEXT.md "reversed posting").
  const series = seriesMonths(input);
  const charges = series.map((s) => s.charge);
  const { due } = judgeRecurring(
    charges,
    countedRows(input.rows, month, today),
    monthEnd,
    today,
    input.syncDay?.israelDay ?? null,
    new Set(monthReversalsAsOf(input.transactions, today, monthEnd).keys()),
  );
  const dueById = new Map(due.map((c) => [c.id, c]));

  const listed = ({ pattern }: SeriesMonth, amount: number, date: string) => ({
    id: pattern.id,
    merchant: pattern.merchant,
    displayName: pattern.displayName,
    cadence: pattern.cadence,
    amount,
    date,
  });
  const horizon = dayAtUtcMidnight(today).getTime() + horizonDays * MS_PER_DAY;

  const dueCharges: RecurringListedCharge[] = [];
  const laterCharges: RecurringListedCharge[] = [];
  for (const s of series) {
    const d = dueById.get(s.charge.id);
    if (d) {
      dueCharges.push({
        ...listed(s, d.amount, d.expectedDate),
        late: d.late,
        awaitingCategory: d.awaitingCategory,
      });
    } else if (dayAtUtcMidnight(s.next).getTime() <= horizon) {
      laterCharges.push({
        ...listed(s, s.charge.amount, s.next),
        late: false,
        awaitingCategory: false,
      });
    }
  }
  return { charges, due: group(dueCharges), later: group(laterCharges) };
}
