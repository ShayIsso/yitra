import { monthName, type HomeMonth } from "./month";
import type { ActiveOutlook } from "./outlook-view";

/**
 * The month forecast chart's reading of an active outlook (#318). It picks
 * and indexes the series `monthOutlook` returned; the one figure it derives is
 * the month-end's distance from the target (`targetDistance`), so no
 * component ever subtracts money.
 */
export type ForecastView = {
  month: HomeMonth;
  /** Today's day of the month: the axis' "today" mark. */
  today: number;
  /**
   * The last day with data (CONTEXT.md "data day"), where the actual series
   * ends; null when nothing of the month has synced. Later days, today's
   * included, are projected.
   */
  dataDay: number | null;
  /** The day of `projected[0]`: the data day, or day 1 without one. */
  projectedFrom: number;
  daysInMonth: number;
  target: number;
  /** Cumulative net spend, index 0 = day 1, through the data day. */
  actual: readonly number[];
  /** Cumulative projected spend, index 0 = `projectedFrom`, through the last day. */
  projected: readonly number[];
  /** Where the month lands. */
  total: number;
  basis: NonNullable<ActiveOutlook["projectionBasis"]>;
  /** The day the projection first exceeds the target (`crossingDate`), or null. */
  crossingDay: number | null;
  /** Heading over the target: the projection crosses it, or the month is already over. */
  atRisk: boolean;
};

export function forecastView(o: ActiveOutlook, month: HomeMonth): ForecastView | null {
  const p = o.projection;
  if (p === null) return null;
  const projectedFrom = o.dataDay ?? 1;
  const daysInMonth = projectedFrom + p.projected.length - 1;
  return {
    month,
    // `daysLeft` counts today among the days left.
    today: daysInMonth - o.daysLeft + 1,
    dataDay: o.dataDay,
    projectedFrom,
    daysInMonth,
    target: o.target,
    actual: p.actual,
    projected: p.projected,
    total: p.total,
    basis: o.projectionBasis ?? "this-month-pace",
    crossingDay: o.crossingDate === null ? null : Number(o.crossingDate.slice(8, 10)),
    atRisk: o.crossingDate !== null || o.overBy !== null,
  };
}

export type ForecastPoint = { day: number; amount: number; kind: "actual" | "projected" };

/**
 * Cumulative spend on `day`. The data day reads the actual series: on the
 * month's last day the projection's first point already holds the late
 * charges it lands that day, which haven't been spent. A day after the data
 * day is projected even when it has passed: nobody has seen its spend yet.
 */
export function forecastPoint(v: ForecastView, day: number): ForecastPoint {
  return v.dataDay !== null && day <= v.dataDay
    ? { day, amount: v.actual[day - 1], kind: "actual" }
    : { day, amount: v.projected[day - v.projectedFrom], kind: "projected" };
}

export function dayLabel(day: number, month: HomeMonth): string {
  return `${day} ב${monthName(month)}`;
}

const PACE_PHRASE = "בקצב הזה";
const USUAL_PHRASE = "לפי החודש הרגיל שלך";

/** Early in the month the projection is mostly history: it is named so, not a prediction. */
const BASIS_COPY = {
  "this-month-pace": {
    mark: "צפי",
    basisPhrase: PACE_PHRASE,
    crossing: PACE_PHRASE,
    end: "צפי לסוף החודש",
    staysUnder: `${PACE_PHRASE} תישאר מתחת ליעד`,
  },
  "usual-month": {
    mark: "החודש הרגיל שלך",
    basisPhrase: USUAL_PHRASE,
    crossing: `${USUAL_PHRASE},`,
    end: "סוף החודש, לפי החודש הרגיל שלך",
    staysUnder: `${USUAL_PHRASE}, תישאר מתחת ליעד`,
  },
} as const;

export type ForecastWording = {
  /** The projected line's name: legend and scrub readout. */
  mark: string;
  /** The basis as the phrase that leads a statement of where the month lands (#378). */
  basisPhrase: string;
  /** The month-end figure's caption. */
  end: string;
  /** The crossing sentence, or null when the projection doesn't cross. */
  crossing: string | null;
  /**
   * The sentence for a projection that never exceeds the target (#366), or
   * null. Keyed on `atRisk`, not on a missing crossing: an already-over month
   * has no crossing date either (`monthOutlook` drops it as a restated
   * overage), and it gets neither sentence.
   */
  staysUnder: string | null;
};

/**
 * The chart's words for its basis and its crossing. The outlook only puts a
 * crossing on a day after the data day, so one up to today falls on a day
 * the data hasn't reached and may already have happened: it is never told as
 * a coming date.
 */
export function forecastWording(v: ForecastView): ForecastWording {
  const copy = BASIS_COPY[v.basis];
  const crossing =
    v.crossingDay === null
      ? null
      : v.crossingDay <= v.today
        ? `${copy.crossing} ייתכן שהיעד כבר נחצה מאז הסנכרון האחרון`
        : `${copy.crossing} היעד ייחצה ב־${dayLabel(v.crossingDay, v.month)}`;
  return {
    mark: copy.mark,
    basisPhrase: copy.basisPhrase,
    end: copy.end,
    crossing,
    staysUnder: v.atRisk ? null : copy.staysUnder,
  };
}

/** What a scrubbed point is: observed, or the projection by its basis' name. */
export function pointKind(v: ForecastView, point: ForecastPoint): string {
  return point.kind === "actual" ? "בפועל" : BASIS_COPY[v.basis].mark;
}

const KEY_STEP: Record<string, number> = {
  // The time axis runs right-to-left (newest on the left), so left is later.
  ArrowLeft: 1,
  ArrowRight: -1,
  ArrowUp: 1,
  ArrowDown: -1,
  PageUp: 7,
  PageDown: -7,
};

export type KeyPress = Pick<KeyboardEvent, "key" | "altKey" | "ctrlKey" | "metaKey" | "shiftKey">;

/**
 * The day a key moves the scrub to from `day`, or null for a key that doesn't
 * scrub. A modified key is the browser's (Alt+Arrow is Back), never a scrub.
 */
export function scrubDay(v: ForecastView, day: number, press: KeyPress): number | null {
  if (press.altKey || press.ctrlKey || press.metaKey || press.shiftKey) return null;
  const { key } = press;
  if (key === "Home") return 1;
  if (key === "End") return v.daysInMonth;
  const step = KEY_STEP[key];
  if (step === undefined) return null;
  return Math.min(v.daysInMonth, Math.max(1, day + step));
}

/** Headroom above the highest of the target and the series, so neither touches the top. */
const HEADROOM = 1.1;

export type PlotBox = { width: number; height: number; top: number; bottom: number };

export type ForecastGeometry = {
  x: (day: number) => number;
  y: (amount: number) => number;
  actualPath: string;
  projectedPath: string;
};

const round1 = (n: number): number => Math.round(n * 10) / 10;

/**
 * Pixel geometry for a plot `width` × `height`. Day 1 sits at the right edge:
 * the time axis reads right-to-left like every time chart in the app.
 */
export function forecastGeometry(v: ForecastView, box: PlotBox): ForecastGeometry {
  const { width, height, top, bottom } = box;
  const series = [...v.actual, ...v.projected];
  const max = Math.max(v.target, ...series, 1) * HEADROOM;
  const min = Math.min(0, ...series);
  const plot = height - top - bottom;
  const x = (day: number) => round1(width - ((day - 1) / (v.daysInMonth - 1)) * width);
  const y = (amount: number) => round1(top + ((max - amount) / (max - min)) * plot);
  // A lone point (day 1's actual, the last day's projection) is drawn as a
  // zero-length segment: with round caps SVG paints it as a dot, where a bare
  // moveto paints nothing.
  const path = (amounts: readonly number[], firstDay: number) => {
    const points = amounts.map((a, i) => `${x(firstDay + i)},${y(a)}`);
    if (points.length === 1) points.push(points[0]);
    return points.map((p, i) => `${i === 0 ? "M" : "L"}${p}`).join(" ");
  };
  return {
    x,
    y,
    actualPath: path(v.actual, 1),
    projectedPath: path(v.projected, v.projectedFrom),
  };
}

const WEEK_MARKS = [8, 15, 22];
/** A label this close to today gives way to today's own label. */
const TICK_CLEARANCE = 3;

/**
 * An axis label at `at`'s x. Alignment is physical: "right" puts the label's
 * right edge on that x, "left" its left edge, so a label near an end of the
 * plot extends inward and never spills past it.
 */
export type AxisTick = {
  at: number;
  label: number | "today";
  align: "center" | "right" | "left";
};

/** An end's label and a "today" label one day from it don't both fit. */
const END_CLEARANCE = 2;

/**
 * Both ends of the month, the week marks and today. Today's label stays on
 * today's own day; near an end it extends inward from it, and the end's label
 * gives way only when today is the day next to it.
 */
export function axisTicks(v: ForecastView): AxisTick[] {
  const { today, daysInMonth } = v;
  const ticks: AxisTick[] = [];
  if (today === 1) ticks.push({ at: 1, label: "today", align: "right" });
  else if (today - 1 >= END_CLEARANCE) ticks.push({ at: 1, label: 1, align: "right" });
  if (today === daysInMonth) ticks.push({ at: daysInMonth, label: "today", align: "left" });
  else if (daysInMonth - today >= END_CLEARANCE) {
    ticks.push({ at: daysInMonth, label: daysInMonth, align: "left" });
  }
  for (const d of WEEK_MARKS) {
    if (Math.abs(d - today) >= TICK_CLEARANCE) ticks.push({ at: d, label: d, align: "center" });
  }
  if (today !== 1 && today !== daysInMonth) {
    const align =
      today - 1 < TICK_CLEARANCE
        ? "right"
        : daysInMonth - today < TICK_CLEARANCE
          ? "left"
          : "center";
    ticks.push({ at: today, label: "today", align });
  }
  return ticks;
}

export type TargetDistance = {
  /**
   * "on" when a month-end at or under the target misses it by less than a
   * whole shekel, as every forecast figure is shown. Any overshoot is "over":
   * it is a crossing (`crossingDate` counts any amount above the target).
   */
  side: "under" | "over" | "on";
  /**
   * The gap's size; its side is told in `words`, never by sign or colour
   * alone. An overshoot shows at least ₪1, so "over" never reads ₪0.
   */
  amount: number;
  words: string;
};

const SIDE_WORDS: Record<TargetDistance["side"], string> = {
  under: "מתחת ליעד",
  over: "מעל היעד",
  on: "בדיוק ביעד",
};

/** How far from the target the month lands (#366). */
export function targetDistance(v: ForecastView): TargetDistance {
  const gap = Math.round((v.total - v.target) * 100) / 100;
  const side = gap > 0 ? "over" : Math.round(gap) === 0 ? "on" : "under";
  const amount = side === "on" ? 0 : side === "over" ? Math.max(1, gap) : -gap;
  return { side, amount, words: SIDE_WORDS[side] };
}

/** How much history a projection needs, in words (`THIN_HISTORY_MIN_FULL_MONTHS`). */
export function thinHistoryNeed(minFullMonths: number): string {
  return minFullMonths === 1 ? "חודש מלא אחד" : `${minFullMonths} חודשים מלאים`;
}

/** The day under a pointer `offsetFromRight` pixels from the plot's right edge. */
export function dayAtOffset(v: ForecastView, offsetFromRight: number, width: number): number {
  if (width <= 0) return v.today;
  const fraction = Math.min(1, Math.max(0, offsetFromRight / width));
  return Math.round(fraction * (v.daysInMonth - 1)) + 1;
}
