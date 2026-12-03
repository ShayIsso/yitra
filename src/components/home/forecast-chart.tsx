"use client";

import * as React from "react";
import { ChartLineUpIcon, WarningCircleIcon } from "@/components/icons";
import { Amount, formatAmount } from "@/components/ui/amount";
import { useMeasuredSize } from "@/components/use-measured-size";
import { THIN_HISTORY_MIN_FULL_MONTHS } from "@/lib/budgets/thin-history";
import { cn } from "@/lib/utils";
import {
  axisTicks,
  dayAtOffset,
  forecastGeometry,
  forecastPoint,
  forecastView,
  scrubDay,
  staysUnderSentence,
  targetDistance,
  thinHistoryNeed,
  type AxisTick,
  type ForecastPoint,
  type ForecastView,
} from "./forecast-view";
import { HeroBone } from "./hero-states";
import { monthName, type HomeMonth } from "./month";
import type { ActiveOutlook, OutlookOf } from "./outlook-view";

/*
 * The month forecast (#318): actual cumulative spend, the target and the
 * projected path, from the outlook the hero already loaded. Three marks and
 * nothing else; every figure is a field `monthOutlook` returned or one its
 * view-model derived. Below `lg` it is a card under the hero; from `lg` the
 * hero holds it beside the figure (#366).
 */

const PLOT_TOP = 8;
const PLOT_BOTTOM = 6;

type Surface = "card" | "hero";

/**
 * The forecast's ink on each surface. On the hero only hero tokens draw it,
 * and coral marks only the crossing warning: the three marks tell themselves
 * apart by stroke (solid, dotted, dashed), never by colour alone.
 */
const INK = {
  card: {
    muted: "text-muted-foreground",
    strong: "text-foreground",
    warning: "text-attention-text",
    over: "text-attention-text",
    ring: "focus-visible:ring-ring/50",
    actual: "var(--foreground)",
    target: "var(--muted-foreground)",
    guide: "var(--muted-foreground)",
    projected: "var(--primary)",
    projectedAtRisk: "var(--attention-text)",
    marker: "var(--card)",
    actualSwatch: "border-foreground",
    targetSwatch: "border-muted-foreground",
    projectedSwatch: "border-primary",
    projectedAtRiskSwatch: "border-attention-text",
  },
  hero: {
    muted: "text-hero-muted",
    strong: "text-hero-foreground",
    warning: "text-attention",
    over: "text-hero-foreground",
    ring: "focus-visible:ring-hero-foreground/60",
    actual: "var(--hero-foreground)",
    target: "var(--hero-muted)",
    guide: "var(--hero-muted)",
    projected: "var(--hero-foreground)",
    projectedAtRisk: "var(--hero-foreground)",
    marker: "var(--hero)",
    actualSwatch: "border-hero-foreground",
    targetSwatch: "border-hero-muted",
    projectedSwatch: "border-hero-foreground",
    projectedAtRiskSwatch: "border-hero-foreground",
  },
} as const satisfies Record<Surface, Record<string, string>>;

type Ink = (typeof INK)[Surface];

/** Early in the month the projection is mostly history: it is named so, not a prediction. */
const BASIS_COPY = {
  "this-month-pace": { mark: "צפי", crossing: "בקצב הזה", end: "צפי לסוף החודש" },
  "usual-month": {
    mark: "החודש הרגיל שלך",
    crossing: "לפי החודש הרגיל שלך,",
    end: "סוף החודש, לפי החודש הרגיל שלך",
  },
} as const;

function dayLabel(day: number, month: HomeMonth): string {
  return `${day} ב${monthName(month)}`;
}

function pointKind(point: ForecastPoint, basis: ForecastView["basis"]): string {
  return point.kind === "actual" ? "בפועל" : BASIS_COPY[basis].mark;
}

/**
 * The forecast section for an outlook that can have one: active, or thin
 * history (no target yet), which, like an active month without a projection,
 * gets the plain explanation instead of a chart.
 */
export function ForecastChart({
  outlook,
  month,
  busy = false,
}: {
  outlook: ActiveOutlook | OutlookOf<"thin-history">;
  month: HomeMonth;
  /**
   * The next month is loading: this one stays, dimmed and inert, so it can't
   * be scrubbed or read out as if it were the month asked for.
   */
  busy?: boolean;
}) {
  const titleId = React.useId();
  const view = React.useMemo(
    () => (outlook.state === "active" ? forecastView(outlook, month) : null),
    [outlook, month],
  );
  return (
    <section
      aria-labelledby={titleId}
      aria-busy={busy || undefined}
      className={cn(
        "bg-card text-card-foreground flex flex-col gap-4 rounded-xl border border-[color:var(--card-border)] p-5 shadow-[var(--card-shadow)] transition-opacity duration-150 sm:p-6",
        busy && "opacity-60",
      )}
    >
      {view === null ? (
        <ThinHistory titleId={titleId} hasTarget={outlook.state === "active"} />
      ) : (
        <Forecast
          view={view}
          surface="card"
          busy={busy}
          header={
            <div className="flex flex-col gap-x-4 gap-y-2 sm:flex-row sm:items-center sm:justify-between">
              <Title id={titleId} />
              <Legend view={view} ink={INK.card} />
            </div>
          }
        />
      )}
    </section>
  );
}

/**
 * The forecast as the hero's second column from `lg` (#366): no card, no
 * visible title (the hero's month names it), every line on one row so its
 * height never depends on the figures and the skeleton can reserve it.
 */
export function HeroForecast({ view, busy }: { view: ForecastView; busy: boolean }) {
  const titleId = React.useId();
  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-3">
      <h3 id={titleId} className="sr-only">
        {FORECAST_TITLE}
      </h3>
      <Forecast
        view={view}
        surface="hero"
        busy={busy}
        header={<Legend view={view} ink={INK.hero} />}
      />
    </section>
  );
}

/** The hero forecast's placeholder, line for line in the same steps and heights. */
export function HeroForecastSkeleton() {
  return (
    <div aria-hidden="true" className="flex flex-col gap-3">
      <p className="text-caption">
        <HeroBone className="w-48" />
      </p>
      <p className={cn("text-body", SENTENCE_LINE)}>
        <HeroBone className="w-56" />
      </p>
      <div className="flex flex-col">
        <p className="text-caption">
          <HeroBone className="w-24" />
        </p>
        <p className="text-lead">
          <HeroBone className="w-40" />
        </p>
      </div>
      <div className="flex flex-col gap-1.5">
        <HeroBone className={cn("block", PLOT_HEIGHT.hero)} />
        <div className="h-4" />
      </div>
    </div>
  );
}

const FORECAST_TITLE = "לאן החודש הולך";

/** One body line, held even when there is no sentence (an already-over month) so the column keeps its height. */
const SENTENCE_LINE = "min-h-lh";

const PLOT_HEIGHT: Record<Surface, string> = { card: "h-28 sm:h-36", hero: "h-36" };

function Title({ id }: { id: string }) {
  return (
    <h2 id={id} className="text-lead font-semibold">
      {FORECAST_TITLE}
    </h2>
  );
}

function ThinHistory({ titleId, hasTarget }: { titleId: string; hasTarget: boolean }) {
  return (
    <>
      <Title id={titleId} />
      <div className="flex items-start gap-3">
        <span className="bg-muted text-muted-foreground grid size-10 shrink-0 place-items-center rounded-full">
          <ChartLineUpIcon weight="duotone" className="size-5" />
        </span>
        <p className="text-muted-foreground text-body max-w-prose text-pretty">
          {`כדי להעריך לאן החודש הולך צריך לפחות ${thinHistoryNeed(THIN_HISTORY_MIN_FULL_MONTHS)} של היסטוריה מכל החשבונות המחוברים. עד אז מוצג רק מה שכבר יצא${hasTarget ? " וכמה נשאר" : ""}.`}
        </p>
      </div>
    </>
  );
}

function Forecast({
  view,
  surface,
  busy,
  header,
}: {
  view: ForecastView;
  surface: Surface;
  busy: boolean;
  header: React.ReactNode;
}) {
  const [scrubbed, setScrubbed] = React.useState<number | null>(null);
  // Going busy drops the scrub: the plot turns inert, so no pointerleave or
  // blur would clear it, and it must not come back over the next answer.
  const [wasBusy, setWasBusy] = React.useState(busy);
  if (busy !== wasBusy) {
    setWasBusy(busy);
    if (busy) setScrubbed(null);
  }
  const readoutId = React.useId();
  const point = forecastPoint(view, scrubbed ?? view.today);
  const copy = BASIS_COPY[view.basis];
  const ink = INK[surface];
  const hero = surface === "hero";
  const staysUnder = staysUnderSentence(view);

  return (
    <>
      {header}

      {view.crossingDay !== null ? (
        <p className="text-body flex items-start gap-2 text-pretty">
          <WarningCircleIcon weight="fill" className={cn("mt-0.5 size-4 shrink-0", ink.warning)} />
          <span>
            {copy.crossing} היעד ייחצה ב־{dayLabel(view.crossingDay, view.month)}
          </span>
        </p>
      ) : staysUnder !== null ? (
        <p className={cn("text-body text-pretty", ink.muted)}>{staysUnder}</p>
      ) : (
        // An already-over month has no sentence here: the hero's figure says it.
        hero && <p aria-hidden="true" className={cn("text-body", SENTENCE_LINE)} />
      )}

      <div id={readoutId} className="flex flex-col">
        <p className={cn("text-caption", ink.muted)}>
          {scrubbed === null
            ? copy.end
            : `${dayLabel(scrubbed, view.month)} · ${pointKind(point, view.basis)}`}
        </p>
        <p className="text-lead font-semibold">
          {scrubbed === null ? (
            <>
              ≈ <Amount amount={view.total} colorize={false} fractionDigits={0} />
              <Distance view={view} ink={ink} />
            </>
          ) : (
            <>
              <Amount amount={point.amount} colorize={false} fractionDigits={0} />
              <span className={cn("text-body font-normal", ink.muted)}> מצטבר</span>
            </>
          )}
        </p>
      </div>

      <Plot
        view={view}
        surface={surface}
        busy={busy}
        scrubbed={scrubbed}
        point={point}
        readoutId={readoutId}
        onScrub={setScrubbed}
      />
    </>
  );
}

function Plot({
  view,
  surface,
  busy,
  scrubbed,
  point,
  readoutId,
  onScrub,
}: {
  view: ForecastView;
  surface: Surface;
  busy: boolean;
  scrubbed: number | null;
  point: ForecastPoint;
  readoutId: string;
  onScrub: React.Dispatch<React.SetStateAction<number | null>>;
}) {
  const [ref, { width, height }] = useMeasuredSize<HTMLDivElement>();
  const geometry = React.useMemo(
    () =>
      width > 0 && height > 0
        ? forecastGeometry(view, { width, height, top: PLOT_TOP, bottom: PLOT_BOTTOM })
        : null,
    [view, width, height],
  );

  function dayAt(e: React.PointerEvent<HTMLDivElement>): number {
    const rect = e.currentTarget.getBoundingClientRect();
    return dayAtOffset(view, rect.right - e.clientX, rect.width);
  }

  /** The day the keyboard last chose while the slider has focus. */
  const keyDay = React.useRef<number | null>(null);

  // Pointer scrubbing never takes focus (see onMouseDown), so focus means the
  // keyboard: a released pointer returns a focused slider to the keyboard's
  // day (today until a key moves it), and otherwise clears the marker. Either
  // way the marker and the announced value stay the same day.
  function release(el: HTMLElement) {
    onScrub(document.activeElement === el ? (keyDay.current ?? view.today) : null);
  }

  const ink = INK[surface];

  return (
    <div inert={busy} className="flex flex-col gap-1.5">
      <div
        ref={ref}
        role="slider"
        tabIndex={0}
        aria-label="הוצאה מצטברת לפי יום בחודש"
        aria-describedby={readoutId}
        aria-orientation="horizontal"
        aria-valuemin={1}
        aria-valuemax={view.daysInMonth}
        aria-valuenow={point.day}
        aria-valuetext={`${dayLabel(point.day, view.month)}: ${formatAmount(point.amount, "ILS", 0)}, ${pointKind(point, view.basis)}`}
        onKeyDown={(e) => {
          const next = scrubDay(view, scrubbed ?? view.today, e);
          if (next === null) return;
          e.preventDefault();
          keyDay.current = next;
          onScrub(next);
        }}
        // Focus shows the day the slider reports, so the readout and the
        // announced value never disagree.
        onFocus={() => onScrub((day) => day ?? view.today)}
        onBlur={() => {
          keyDay.current = null;
          onScrub(null);
        }}
        onMouseDown={(e) => e.preventDefault()}
        onPointerDown={(e) => {
          // A drag here scrubs: the hero's month swipe (MonthHero) never sees it.
          e.stopPropagation();
          // Keep a touch drag on the plot even when it strays off it.
          if (e.pointerType !== "mouse") e.currentTarget.setPointerCapture(e.pointerId);
          onScrub(dayAt(e));
        }}
        onPointerMove={(e) => {
          if (e.pointerType === "mouse" || e.buttons > 0) onScrub(dayAt(e));
        }}
        onPointerUp={(e) => {
          if (e.pointerType !== "mouse") release(e.currentTarget);
        }}
        onPointerLeave={(e) => {
          if (e.pointerType === "mouse") release(e.currentTarget);
        }}
        onPointerCancel={(e) => release(e.currentTarget)}
        className={cn(
          "relative w-full cursor-crosshair touch-pan-y rounded-lg outline-none select-none focus-visible:ring-3",
          ink.ring,
          PLOT_HEIGHT[surface],
        )}
      >
        {geometry && (
          <svg
            width={width}
            height={height}
            aria-hidden="true"
            className="absolute inset-0 overflow-visible"
          >
            <line
              x1={0}
              x2={width}
              y1={geometry.y(view.target)}
              y2={geometry.y(view.target)}
              stroke={ink.target}
              strokeWidth={1.5}
              strokeDasharray="6 5"
            />
            <path
              d={geometry.projectedPath}
              fill="none"
              stroke={view.atRisk ? ink.projectedAtRisk : ink.projected}
              strokeWidth={2.5}
              strokeDasharray="0.5 6"
              strokeLinejoin="round"
              strokeLinecap="round"
            />
            {/* Actual drawn last, over the projection's start, so day 1's lone dot shows. */}
            <path
              d={geometry.actualPath}
              fill="none"
              stroke={ink.actual}
              strokeWidth={2.5}
              strokeLinejoin="round"
              strokeLinecap="round"
            />
            {scrubbed !== null && (
              <g>
                <line
                  x1={geometry.x(scrubbed)}
                  x2={geometry.x(scrubbed)}
                  y1={0}
                  y2={height}
                  stroke={ink.guide}
                  strokeWidth={1}
                />
                <circle
                  cx={geometry.x(scrubbed)}
                  cy={geometry.y(point.amount)}
                  r={5}
                  fill={ink.marker}
                  stroke={ink.actual}
                  strokeWidth={2.5}
                />
              </g>
            )}
          </svg>
        )}
      </div>
      {/* Physical `left`, not a logical inset: the ticks follow the SVG's pixel x. */}
      <div aria-hidden="true" className={cn("text-caption relative h-4 tabular-nums", ink.muted)}>
        {geometry &&
          axisTicks(view).map((t) => (
            <span
              key={t.at}
              className={cn(
                "absolute top-0 whitespace-nowrap",
                TICK_ALIGN[t.align],
                t.label === "today" && cn(ink.strong, "font-semibold"),
              )}
              style={{ left: geometry.x(t.at) }}
            >
              {t.label === "today" ? "היום" : t.label}
            </span>
          ))}
      </div>
    </div>
  );
}

/** Day 1's x is the plot's right edge, the last day's its left edge. */
const TICK_ALIGN: Record<AxisTick["align"], string> = {
  right: "-translate-x-full",
  center: "-translate-x-1/2",
  left: "",
};

function Swatch({ className }: { className: string }) {
  return <span aria-hidden="true" className={cn("inline-block w-4 border-t-2", className)} />;
}

function Legend({ view, ink }: { view: ForecastView; ink: Ink }) {
  return (
    <ul className={cn("text-caption flex flex-wrap items-center gap-x-4 gap-y-1", ink.muted)}>
      <li className="flex items-center gap-1.5">
        <Swatch className={ink.actualSwatch} />
        בפועל
      </li>
      <li className="flex items-center gap-1.5">
        <Swatch
          className={cn(
            "border-dotted",
            view.atRisk ? ink.projectedAtRiskSwatch : ink.projectedSwatch,
          )}
        />
        {BASIS_COPY[view.basis].mark}
      </li>
      <li className="flex items-center gap-1.5">
        <Swatch className={cn("border-dashed", ink.targetSwatch)} />
        יעד <Amount amount={view.target} colorize={false} fractionDigits={0} />
      </li>
    </ul>
  );
}

/** The month-end's distance from the target (#366): always in words, coral only on the card. */
function Distance({ view, ink }: { view: ForecastView; ink: Ink }) {
  const d = targetDistance(view);
  return (
    <span className={cn("text-body font-normal", d.side === "over" ? ink.over : ink.muted)}>
      {" · "}
      {d.side !== "on" && (
        <>
          <Amount amount={d.amount} colorize={false} fractionDigits={0} />{" "}
        </>
      )}
      {d.words}
    </span>
  );
}
