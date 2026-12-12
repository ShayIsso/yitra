import type { MonthChange } from "@/lib/analytics/month-metrics";
import type {
  CategoryChange,
  HomeCategoryTrend,
  HomeTrendComparison,
  HomeTrendPoint,
  HomeTrendTotals,
  HomeTrends,
  QuietCategory,
} from "@/lib/reports/home-trends";
import { toAgorot } from "@/lib/analytics/agorot";
import {
  formatPointsDelta,
  formatSignedILS,
  formatSignedPercent,
} from "@/components/reports/format";
import { comparedDaysLabel, monthName } from "../month";
import type { SectionFigures } from "../outlook-view";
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
  const hidden = notSynced === null ? -1 : selectedIndex;
  const series = months.map((m, i) => (m.hasData && i !== hidden ? m[key] : null));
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

/**
 * What a change is measured against, in words ("מול …" is the chip's): the
 * days compared when the comparison stops at the data day, before today.
 */
export function comparisonLabel({
  basis,
  previousMonth,
  comparedThrough,
}: Pick<
  Extract<HomeTrendComparison, { state: "shown" }>,
  "basis" | "previousMonth" | "comparedThrough"
>): string {
  if (comparedThrough !== undefined) return comparedDaysLabel(previousMonth, comparedThrough);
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
 * largest figure among the drawn months. A negative month figure (a net-refund
 * month) has no bar. A month for which `drawn` is false takes no part in the
 * scale, so it cannot shrink the bars that are on screen (#411).
 */
export function chartColumns(
  months: readonly { income: number; expenses: number }[],
  drawn: (index: number) => boolean = () => true,
): { income: number; expenses: number }[] {
  const max = Math.max(0, ...months.flatMap((m, i) => (drawn(i) ? [m.income, m.expenses] : [])));
  const scale = (v: number) => (max > 0 ? Math.max(0, v) / max : 0);
  return months.map((m) => ({ income: scale(m.income), expenses: scale(m.expenses) }));
}

export type CategoriesView =
  | { kind: "wait" }
  | { kind: "unsynced"; text: string }
  | {
      kind: "list";
      total: number;
      rows: HomeCategoryTrend[];
      quiet: QuietCategory[];
      /** The shown month in each row's series. */
      selectedIndex: number;
    };

/**
 * Where the month's money went: held while its read or its sync fact is
 * pending; while nothing of the month has synced, the not-synced line in
 * place of the list, its empty state and the quiet categories (#392). Decided
 * by the flag, never by the rows, since a bank lists installments ahead.
 */
export function categoriesView(
  figures: SectionFigures,
  data: Pick<HomeTrends, "categories" | "quiet" | "selectedIndex"> | null,
): CategoriesView {
  if (figures.kind === "wait" || data === null) return { kind: "wait" };
  if (figures.notSynced !== null) return { kind: "unsynced", text: figures.notSynced };
  return {
    kind: "list",
    ...data.categories,
    quiet: data.quiet,
    selectedIndex: data.selectedIndex,
  };
}

export type YearSlot =
  | {
      kind: "figures";
      income: number;
      expenses: number;
      /** Bar lengths, by {@link chartColumns}. */
      bars: { income: number; expenses: number };
    }
  | { kind: "unsynced"; text: string };

export type YearChartView =
  | { kind: "wait" }
  | { kind: "show"; months: HomeTrendPoint[]; slots: YearSlot[] };

/**
 * The twelve-month chart's slots, aligned to `months`. While nothing of the
 * shown month has synced, its slot has no bars and its only words are the
 * line saying so (#392). The scale comes from the drawn months only (#411),
 * so the other bars change height on the day the hidden month first syncs.
 */
export function yearChartView(
  figures: SectionFigures,
  data: Pick<HomeTrends, "months" | "selectedIndex"> | null,
): YearChartView {
  if (figures.kind === "wait" || data === null) return { kind: "wait" };
  const { notSynced } = figures;
  const hiddenText = (i: number) => (i === data.selectedIndex ? notSynced : null);
  const columns = chartColumns(data.months, (i) => hiddenText(i) === null);
  return {
    kind: "show",
    months: data.months,
    slots: data.months.map((m, i): YearSlot => {
      const text = hiddenText(i);
      return text !== null
        ? { kind: "unsynced", text }
        : { kind: "figures", income: m.income, expenses: m.expenses, bars: columns[i] };
    }),
  };
}
