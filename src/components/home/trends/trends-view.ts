import type { MonthChange } from "@/lib/analytics/month-metrics";
import type {
  CategoryChange,
  HomeTrendComparison,
  HomeTrendTotals,
  HomeTrends,
} from "@/lib/reports/home-trends";
import { toAgorot } from "@/lib/analytics/agorot";
import {
  formatPointsDelta,
  formatSignedILS,
  formatSignedPercent,
} from "@/components/reports/format";
import { monthName } from "../month";
import type { DeltaView } from "@/components/reports/parts";

/**
 * Presentation for the home trend sections (#320). Client-only callers
 * (hydration rule, CLAUDE.md). Nothing here computes money: changes arrive
 * computed from `/api/home-trends`; these helpers only word and place them,
 * and `DeltaChip` judges them.
 */

const FLAT: DeltaView = { direction: "flat", label: "ללא שינוי" };

/**
 * A month-over-month change: a signed percent, or signed shekels when the
 * server judged a ratio misleading. Intl anchors the sign with a
 * left-to-right mark, so in RTL it sits on the number's left.
 */
export function changeView(change: MonthChange): DeltaView {
  if (Math.round(change.amount) === 0) return FLAT;
  return {
    direction: change.amount > 0 ? "up" : "down",
    label:
      change.percent !== null && Math.round(change.percent) !== 0
        ? formatSignedPercent(change.percent)
        : formatSignedILS(change.amount),
  };
}

/** The savings rate's move, in percentage points. */
export function rateChangeView(points: number): DeltaView {
  if (Math.round(points) === 0) return FLAT;
  return { direction: points > 0 ? "up" : "down", label: formatPointsDelta(points) };
}

/**
 * A category's change. One that spent nothing all last month is new, with no
 * baseline to rise from; one that did is never new, though a running month's
 * change is month-to-date and may find nothing yet on those days.
 */
export function categoryChangeView(change: CategoryChange): DeltaView {
  if (change.previousWhole <= 0) return { direction: "flat", label: "חדש" };
  return changeView(change);
}

/** The stat tiles' figures. */
export const STAT_TILE_KEYS = [
  "income",
  "expenses",
  "netSavings",
  "savingsRate",
  "investment",
] as const satisfies readonly (keyof HomeTrendTotals)[];

export type StatTileKey = (typeof STAT_TILE_KEYS)[number];

export type StatTilesData = Pick<HomeTrends, "totals" | "months" | "selectedIndex" | "comparison">;

export type StatTileView = {
  value:
    | { kind: "amount"; amount: number }
    | { kind: "rate"; rate: number }
    /** No rate: the explainer note says why. */
    | { kind: "none" }
    /** Nothing of the month has synced: no figure at all (#375). */
    | { kind: "unsynced"; text: string };
  /** Net deployment below zero: more came back than went in (CONTEXT.md "net outflow"). */
  netWithdrawal: boolean;
  note: { kind: "explainer"; text: string } | { kind: "change"; change: DeltaView } | null;
  /** The tile's twelve months; a month with no rows is unknown, not ₪0, so the line breaks there. */
  series: (number | null)[];
};

function tileChange(key: StatTileKey, comparison: HomeTrendComparison): DeltaView | null {
  if (comparison.state !== "shown") return null;
  if (key === "savingsRate") {
    return comparison.savingsRate === null ? null : rateChangeView(comparison.savingsRate);
  }
  return changeView(comparison[key]);
}

/**
 * One stat tile. `notSynced` is the line for a current month nothing of which
 * has synced (`isMonthUnsynced`), else null: then no figure, change or point
 * of this month is drawn, since its ₪0 (or the rows a bank lists ahead) would
 * read as a result. Decided by that flag, never by the figures.
 */
export function statTileView(
  key: StatTileKey,
  { totals, months, selectedIndex, comparison }: StatTilesData,
  notSynced: string | null,
): StatTileView {
  const series = months.map((m, i) =>
    m.hasData && !(notSynced !== null && i === selectedIndex) ? m[key] : null,
  );
  if (notSynced !== null) {
    return {
      value: { kind: "unsynced", text: notSynced },
      netWithdrawal: false,
      note: null,
      series,
    };
  }
  const change = tileChange(key, comparison);
  if (key === "savingsRate") {
    const rate = totals.savingsRate;
    return {
      value: rate === null ? { kind: "none" } : { kind: "rate", rate },
      netWithdrawal: false,
      note:
        rate === null
          ? {
              kind: "explainer",
              text: totals.income <= 0 ? "אין הכנסה בחודש" : "לא בר השוואה החודש",
            }
          : change && { kind: "change", change },
      series,
    };
  }
  return {
    value: { kind: "amount", amount: totals[key] },
    netWithdrawal: key === "investment" && totals.investment < 0,
    note: change && { kind: "change", change },
    series,
  };
}

/** Under the stat tiles' heading: the month isn't synced yet, or the comparison. */
export function statsCaption(comparison: HomeTrendComparison, notSynced: string | null): string {
  return notSynced ?? comparisonCaption(comparison);
}

/** The comparison, or why there is none, under the stat tiles' heading. */
export function comparisonCaption(comparison: HomeTrendComparison): string {
  switch (comparison.state) {
    case "shown":
      return `מול ${comparisonLabel(comparison)}`;
    case "early":
      return `ההשוואה לחודש הקודם תופיע מה־${comparison.visibleFromDay} בחודש`;
    case "incomplete-history":
      return "החודש הקודם לא סונכרן במלואו, אז אין השוואה";
    case "no-history":
      return "אין חודש קודם להשוואה";
  }
}

/** What a change is measured against, in words ("מול …" is the chip's). */
export function comparisonLabel({
  basis,
  previousMonth,
}: Pick<Extract<HomeTrendComparison, { state: "shown" }>, "basis" | "previousMonth">): string {
  const name = monthName(previousMonth);
  return basis === "month-to-date" ? `אותם ימים ב${name}` : name;
}

export type SparkPoint = { x: number; y: number } | null;

/**
 * Where each of `values` sits in a `width` × `height` box: the oldest at the
 * right edge and the newest at the left, since time charts read right to left
 * (spec #312). A missing value has no point. `pad` keeps the extremes clear
 * of the top and bottom edges.
 */
export function sparklinePoints(
  values: readonly (number | null)[],
  width: number,
  height: number,
  pad = 0,
): SparkPoint[] {
  const present = values.filter((v): v is number => v !== null);
  const min = Math.min(...present);
  const max = Math.max(...present);
  const step = values.length > 1 ? width / (values.length - 1) : 0;
  return values.map((v, i) =>
    v === null
      ? null
      : {
          x: toAgorot(width - i * step),
          y:
            max === min
              ? height / 2
              : toAgorot(height - pad - ((v - min) / (max - min)) * (height - 2 * pad)),
        },
  );
}

/** An SVG path through {@link sparklinePoints}; a missing value breaks the line. */
export function sparklinePath(
  values: readonly (number | null)[],
  width: number,
  height: number,
  pad = 0,
): string {
  let path = "";
  let drawing = false;
  for (const p of sparklinePoints(values, width, height, pad)) {
    if (p === null) {
      drawing = false;
      continue;
    }
    path += `${drawing ? "L" : "M"}${p.x},${p.y}`;
    drawing = true;
  }
  return path;
}

/**
 * Bar lengths for the income-versus-expense chart, each a fraction of the
 * window's largest figure. A negative month figure (a net-refund month) has
 * no bar.
 */
export function chartColumns(
  months: readonly { income: number; expenses: number }[],
): { income: number; expenses: number }[] {
  const max = Math.max(0, ...months.flatMap((m) => [m.income, m.expenses]));
  const scale = (v: number) => (max > 0 ? Math.max(0, v) / max : 0);
  return months.map((m) => ({ income: scale(m.income), expenses: scale(m.expenses) }));
}
