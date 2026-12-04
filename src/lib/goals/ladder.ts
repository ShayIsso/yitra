/**
 * Pure waterfall fold for the goal ladder (CONTEXT.md "goal ladder", "savings
 * pool"). No DB, no `new Date()` — the pool total and the ordered active goals
 * are passed in. The fold is stateless: distribute the current pool top-down,
 * each rung claiming up to its need (target − opening), the remainder spilling
 * to the next rung. A shrinking pool retreats bottom-first by construction
 * (there is no drain rule), so the top priority is the most protected.
 *
 * Amended by #183 — supersedes the per-goal independent accumulation of #105 §5,
 * where the same shekel advanced every goal at once.
 */
import {
  computeDeadlinePace,
  computeGoalPaceVerdict,
  computeGoalProgress,
  monthsBetween,
  type GoalPaceVerdict,
  type MonthlyTransactions,
  type YearMonth,
} from "./progress";

/** One active goal's ladder inputs. Priority is the array position (index 0 = top rung). */
export type LadderGoal = {
  id: string;
  opening: number;
  target: number;
  startMonth: YearMonth;
  targetMonth: YearMonth | null;
};

export type LadderRung = {
  id: string;
  opening: number;
  /** need = max(0, target − opening): this goal's claim on the pool. */
  need: number;
  /** Pool slice this rung receives, in [0, need]. */
  fill: number;
  /** opening + fill, capped at target — the display value, never past 100%. */
  current: number;
  target: number;
  /** Linear deadline pace over the months ended before currentMonth; null for open-ended goals. */
  expected: number | null;
  /** This rung's ended-months value (the same fold over the pool at last month's end) against `expected`. */
  paceVerdict: GoalPaceVerdict;
};

export type LadderDistribution = {
  pool: number;
  rungs: LadderRung[];
  /** Pool beyond all active needs (עודף ללא יעד); 0 unless the pool exceeds them. */
  surplus: number;
};

/**
 * Savings pool (CONTEXT.md "savings pool"): cumulative Net Savings since the
 * tracking-since month through currentMonth. Reuses the progress core's window
 * fold with a zero opening — the pool is one global stream, never per-goal.
 */
export function computeSavingsPool(
  trackingSince: YearMonth,
  currentMonth: YearMonth,
  monthly: MonthlyTransactions[],
): number {
  return computeGoalProgress(0, trackingSince, currentMonth, monthly).cumulativeNetSavings;
}

const need = (g: LadderGoal) => Math.max(0, g.target - g.opening);

/** Each rung's `clamp(pool − needConsumedAbove, 0, need)`, top rung first. */
function foldFills(pool: number, goals: LadderGoal[]): number[] {
  let consumed = 0;
  return goals.map((g) => {
    const fill = Math.max(0, Math.min(need(g), pool - consumed));
    consumed += need(g);
    return fill;
  });
}

const displayValue = (g: LadderGoal, fill: number) => Math.min(g.target, g.opening + fill);

const onPaceUnlessOpenEnded = (expected: number | null): GoalPaceVerdict =>
  expected === null ? "no-deadline" : "ahead-or-on-pace";

/**
 * The stateless ladder fold. `goals` is already in priority order (top rung
 * first). Each rung's fill is `clamp(pool − needConsumedAbove, 0, need)`, so a
 * negative or under-filling pool leaves lower rungs at 0 (bottom-first retreat)
 * and no shekel is counted toward two goals.
 *
 * Pace compares like with like (#382): the expected line counts ended months
 * only, so the verdict reads the same fold over `endedMonthsPool`, the pool at
 * the end of the month before `currentMonth`. Today's pool would count the
 * current month's partial net, which dips before salary day. `null` means no
 * month of the pool has ended yet, and a paced goal reads on pace.
 */
export function distributeLadder(
  pool: number,
  goals: LadderGoal[],
  currentMonth: YearMonth,
  endedMonthsPool: number | null,
): LadderDistribution {
  const fills = foldFills(pool, goals);
  const endedFills = endedMonthsPool === null ? null : foldFills(endedMonthsPool, goals);

  const rungs: LadderRung[] = goals.map((g, i) => {
    const expected = computeDeadlinePace(
      g.opening,
      g.target,
      g.startMonth,
      g.targetMonth,
      currentMonth,
    );
    const paceVerdict: GoalPaceVerdict =
      endedFills === null
        ? onPaceUnlessOpenEnded(expected)
        : computeGoalPaceVerdict(displayValue(g, endedFills[i]), expected);
    return {
      id: g.id,
      opening: g.opening,
      need: need(g),
      fill: fills[i],
      current: displayValue(g, fills[i]),
      target: g.target,
      expected,
      paceVerdict,
    };
  });

  const totalNeed = goals.reduce((sum, g) => sum + need(g), 0);
  return { pool, rungs, surplus: Math.max(0, pool - totalNeed) };
}

function previousMonth(m: YearMonth): YearMonth {
  return m.month === 1 ? { year: m.year - 1, month: 12 } : { year: m.year, month: m.month - 1 };
}

/**
 * The live ladder from the tracking-since month and the loaded months: the
 * displayed fill from the pool through `currentMonth`, the pace verdict from
 * the pool through the month before it (see {@link distributeLadder}). Without
 * a tracking-since month the pool is 0 — the baseline is never inferred.
 */
export function buildGoalLadder(input: {
  trackingSince: YearMonth | null;
  currentMonth: YearMonth;
  monthly: MonthlyTransactions[];
  goals: LadderGoal[];
}): LadderDistribution {
  const { trackingSince, currentMonth, monthly, goals } = input;
  if (!trackingSince) return distributeLadder(0, goals, currentMonth, 0);

  const pool = computeSavingsPool(trackingSince, currentMonth, monthly);
  const endedMonthsPool =
    monthsBetween(trackingSince, currentMonth) > 0
      ? computeSavingsPool(trackingSince, previousMonth(currentMonth), monthly)
      : null;
  return distributeLadder(pool, goals, currentMonth, endedMonthsPool);
}
