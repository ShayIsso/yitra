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
  reversedPostingIds,
  toAgorot,
  type AnalyticsTransaction,
  type ReconciliationRole,
} from "@/lib/analytics";
import {
  DEFAULT_HORIZON_DAYS,
  projectSeries,
  type Cadence,
  type DetectionTransaction,
  type PersistedRecurringPattern,
} from "@/lib/recurring-detection";
import { merchantKey, sameMerchant } from "@/lib/transaction-matching";
import type { YearMonth } from "./pace";

export type OutlookRow = {
  id: string;
  /** YYYY-MM-DD, `transactions.date`. */
  date: string;
  description: string;
  chargedAmount: number;
  /** Pairs a `reversed posting` with its credit. */
  categoryId: string | null;
  categoryType: AnalyticsTransaction["categoryType"];
  reconciliationRole: ReconciliationRole | null;
};

/** One live recurring series' charge for the month (CONTEXT.md "projected charge"). */
export type OutlookRecurringCharge = {
  id: string;
  /** Expected charge, positive shekels. */
  amount: number;
  /** YYYY-MM-DD: the calendar due date, or the day the bank lists it this month. */
  expectedDate: string;
  /** Posted this month as a row counted in spent. */
  arrived: boolean;
  /**
   * Ids of the month's spend rows the series posted through. A series whose
   * every posting is a `reversed posting` has not arrived, whatever `arrived`
   * says. Absent: `arrived` is taken as given.
   */
  postingIds?: readonly string[];
  /**
   * Posted this month, but as a row spent doesn't count yet (uncategorized):
   * still due, never late — the bill came, it just isn't categorized.
   */
  awaitingCategory: boolean;
  cadence: Cadence;
};

/** A recurring charge once its arrival has been judged. */
export type JudgedRecurringCharge = Omit<OutlookRecurringCharge, "postingIds">;

export type DueRecurringCharge = JudgedRecurringCharge & {
  /** Its expected date has passed and it hasn't posted: still owed, any day. */
  late: boolean;
};

const CADENCE_MONTHS: Record<Cadence, number> = { monthly: 1, quarterly: 3, annual: 12 };

const MS_PER_DAY = 86_400_000;

/** `isoDate` plus whole calendar months, the day clamped to the target month's length. */
function addCalendarMonths(isoDate: string, months: number): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  const index = y * 12 + (m - 1) + months;
  const { to } = monthDateRange(Math.floor(index / 12), (index % 12) + 1);
  const day = Math.min(d, Number(to.slice(8, 10)));
  return `${to.slice(0, 8)}${String(day).padStart(2, "0")}`;
}

const utcMidnight = (isoDate: string): Date => new Date(`${isoDate}T00:00:00.000Z`);
const isoOf = (date: Date): string => date.toISOString().slice(0, 10);

/**
 * The month's rows that count, through `throughDate` inclusive: inside the
 * month, not future-dated, and not the flagged settlement lump.
 */
export function countedRows(
  rows: readonly OutlookRow[],
  month: YearMonth,
  throughDate: string,
): OutlookRow[] {
  const { from, to } = monthDateRange(month.year, month.month);
  return excludeSettlementLumps(rows).filter(
    (r) => r.date >= from && r.date <= to && r.date <= throughDate,
  );
}

/**
 * Ids of the month's rows that add to spend: expense-typed and not the flagged
 * lump. A recurring series has arrived only through one of these.
 */
export function spendRowIds(rows: readonly OutlookRow[]): Set<string> {
  return new Set(
    excludeSettlementLumps(rows)
      .filter((r) => r.categoryType === "expense")
      .map((r) => r.id),
  );
}

/**
 * The verdict half of the rule: arrival judged against the counted rows
 * (CONTEXT.md "reversed posting"), then which charges are still due in the
 * month ending `monthEnd` and which of those are late on `today`. The month
 * outlook judges its charges here twice: as of today, and as of the data day
 * for its projection.
 *
 * `arrivedInSpent` is what the arrived charges put in spent, the amount the
 * outlook's pace takes out of it. A series with no reversed posting counts its
 * whole amount; one that arrived beside a reversed posting counts at most what
 * its unreversed postings hold, so a reversal never zeroes the pace.
 */
export function judgeRecurring(
  charges: readonly OutlookRecurringCharge[],
  counted: readonly OutlookRow[],
  monthEnd: string,
  today: string,
): { arrived: JudgedRecurringCharge[]; due: DueRecurringCharge[]; arrivedInSpent: number } {
  const reversed = reversedPostingIds(counted);
  const outflowById = new Map(counted.map((r) => [r.id, outflowContribution(r.chargedAmount)]));
  let arrivedInSpent = 0;
  const judged = charges.map(({ postingIds = [], ...charge }) => {
    if (!charge.arrived) return charge;
    const standing = postingIds.filter((id) => !reversed.has(id));
    if (standing.length === postingIds.length) {
      arrivedInSpent += charge.amount;
      return charge;
    }
    if (standing.length === 0) return { ...charge, arrived: false };
    const held = standing.reduce((sum, id) => sum + (outflowById.get(id) ?? 0), 0);
    arrivedInSpent += Math.min(charge.amount, held);
    return charge;
  });
  return {
    arrived: judged.filter((c) => c.arrived),
    due: judged
      .filter((c) => !c.arrived && c.expectedDate <= monthEnd)
      .map((c) => ({ ...c, late: !c.awaitingCategory && c.expectedDate < today })),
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
  patterns: readonly PersistedRecurringPattern[];
  /** Money-out evidence (the recurring store's detection read), any months. */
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
  /** YYYY-MM-DD of the series' next charge after this month's, for "later". */
  next: string;
};

/**
 * Each live, active series' charge for the month. Liveness is ADR-0012's
 * evidence verdict on the home calendar day. Evidence stops at the month's
 * end: rows the bank already lists for later months (installments) would
 * otherwise make a series' latest charge next month's and hide this month's.
 *
 * A series' latest charge this month decides it: dated after today, the bank
 * lists it ahead and it is due that day; up to today, it has arrived when it
 * counts as spend and is otherwise awaiting a category. Every spend row it
 * posted this month through today goes along as its postings, so the verdict
 * can tell a `reversed posting` from an arrival. With no charge this month it
 * is due on its calendar due date: the last charge plus the cadence in
 * calendar months, the day clamped to the month's length. ADR-0012's
 * day-interval projection drifts across month ends (a charge on Jan 31
 * projects to Mar 2, one on the 1st of a 31-day month onto the 31st), so it
 * only dates a charge beyond the month.
 */
function seriesMonths(input: RecurringDueInput): SeriesMonth[] {
  const { month, today } = input;
  const { from, to } = monthDateRange(month.year, month.month);
  const spendIds = spendRowIds(input.rows);
  const evidence = input.transactions.filter((t) => t.date <= to);
  const keyed = evidence
    .map((t) => ({ t, key: merchantKey(t.description) }))
    .sort((a, b) => a.t.date.localeCompare(b.t.date));
  const projections = projectSeries([...input.patterns], evidence, utcMidnight(today));
  const series: SeriesMonth[] = [];

  input.patterns.forEach((pattern, i) => {
    const { isLive, evidence: seen } = projections[i];
    if (pattern.status !== "active" || !isLive || !seen) return;

    const charges = keyed.filter(({ key }) => sameMerchant(key, pattern.merchant)).map((k) => k.t);
    const inMonth = charges.filter((t) => t.date >= from);
    const latest = inMonth.at(-1);
    const lastCharge = isoOf(seen.lastObservedChargeDate);
    const calendarNext = addCalendarMonths(lastCharge, CADENCE_MONTHS[pattern.cadence]);
    const projected = isoOf(seen.projectedDate);
    const base = {
      id: pattern.id,
      amount: toAgorot(seen.observedAmount),
      cadence: pattern.cadence,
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
      const spendPostings = inMonth.filter((t) => t.date <= today && spendIds.has(t.id));
      const posted = latest.date <= today;
      const latestIsSpend = spendPostings.some((t) => t.date === latest.date);
      charge = {
        ...base,
        expectedDate: latest.date,
        arrived: posted && latestIsSpend,
        awaitingCategory: posted && !latestIsSpend,
        postingIds: spendPostings.map((t) => t.id),
      };
    }
    series.push({ pattern, charge, next: projected > to ? projected : calendarNext });
  });
  return series;
}

const byDate = (a: RecurringListedCharge, b: RecurringListedCharge) => a.date.localeCompare(b.date);

function group(charges: RecurringListedCharge[]): RecurringGroup {
  const sorted = [...charges].sort(byDate);
  return { charges: sorted, total: recurringTotal(sorted) };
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
  const series = seriesMonths(input);
  const charges = series.map((s) => s.charge);
  const { due } = judgeRecurring(charges, countedRows(input.rows, month, today), monthEnd, today);
  const dueById = new Map(due.map((c) => [c.id, c]));

  const listed = ({ pattern }: SeriesMonth, amount: number, date: string) => ({
    id: pattern.id,
    merchant: pattern.merchant,
    displayName: pattern.displayName,
    cadence: pattern.cadence,
    amount,
    date,
  });
  const horizon = utcMidnight(today).getTime() + horizonDays * MS_PER_DAY;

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
    } else if (utcMidnight(s.next).getTime() <= horizon) {
      laterCharges.push({
        ...listed(s, s.charge.amount, s.next),
        late: false,
        awaitingCategory: false,
      });
    }
  }
  return { charges, due: group(dueCharges), later: group(laterCharges) };
}
