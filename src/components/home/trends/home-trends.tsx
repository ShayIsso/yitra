"use client";

import * as React from "react";
import Link from "next/link";
import { ReportSection as Section } from "@/components/reports/parts";
import { SectionError, SectionNotSynced } from "../sections/parts";
import { monthKey, reportsMonthHref } from "@/components/reports/format";
import type { HomeTrends as HomeTrendsData } from "@/lib/reports/home-trends";
import { useMonthLoad } from "../month-load";
import { monthName, sameMonth, shiftMonth, type HomeMonth, type MonthRange } from "../month";
import { CategoryList, CategoryListSkeleton } from "./category-list";
import { StatTiles, StatTilesSkeleton } from "./stat-tiles";
import { behindOutlook, sectionFact, sectionFigures, type MonthSyncFact } from "../outlook-view";
import { categoriesView, comparisonLabel, statsCaption, yearChartView } from "./trends-view";
import { YearChart, YearChartSkeleton } from "./year-chart";

async function readTrends(month: HomeMonth, signal: AbortSignal): Promise<HomeTrendsData> {
  const res = await fetch(`/api/home-trends?year=${month.year}&month=${month.month}`, { signal });
  if (!res.ok) throw new Error(String(res.status));
  return res.json() as Promise<HomeTrendsData>;
}

/**
 * The home screen's trend sections (#320): stat tiles, the ranked category
 * list and the twelve-month income-versus-expense chart, all from one
 * `/api/home-trends` read. It loads as soon as it mounts but draws nothing
 * until `visible`, like the sections after it. A refetch of the same month
 * (`refreshKey`: a sync settled, a target saved) keeps the figures on screen
 * until the outlook answers; data older than that answer waits as the skeleton
 * for its own read (`sectionFact`), or shows the error and retry if that read
 * failed. A month change shows the skeleton. Memoized: the home screen re-renders on
 * every clock tick and sync-stream frame.
 */
export const HomeTrends = React.memo(function HomeTrends({
  month,
  range,
  refreshKey,
  visible,
  syncFact,
  outlookDataAt,
  onSelect,
}: {
  month: HomeMonth;
  range: MonthRange;
  refreshKey: string;
  visible: boolean;
  /**
   * This month's sync fact: the stat tiles, categories and chart wait while it
   * is unknown; unsynced, the tiles and the month's chart slot show no
   * figures, and the categories no list.
   */
  syncFact: MonthSyncFact;
  /** The clock reading of the outlook's answer: data older than it is held (`sectionFact`) or, failed, errors. */
  outlookDataAt: number | undefined;
  onSelect: (month: HomeMonth) => void;
}) {
  const [attempt, setAttempt] = React.useState(0);
  const load = useMonthLoad(monthKey(month), `${refreshKey}:${attempt}`, (signal) =>
    // A microtask later, so the hero's outlook request goes out first.
    Promise.resolve().then(() => readTrends(month, signal)),
  );
  // Data behind the outlook answer whose re-read failed is not drawn under the new sync fact.
  const data =
    load.current && !(load.failed && behindOutlook(outlookDataAt, load)) ? load.data : null;
  const failed = data === null && load.failed;
  // A failed answer stays failed until the retry settles; meanwhile the
  // buttons say so and can't restart (and abort) it.
  const retrying = failed && load.pending;
  const retry = () => setAttempt((a) => a + 1);

  if (!visible) return null;

  const comparedTo = data?.comparison.state === "shown" ? comparisonLabel(data.comparison) : null;
  const previous = shiftMonth(month, -1);
  const running = sameMonth(month, range.current);
  const figures = sectionFigures(sectionFact(syncFact, outlookDataAt, load), month);
  const notSynced = figures.kind === "show" ? figures.notSynced : null;
  // Held as the skeleton while the sync fact is unknown, so a month's ₪0 never flashes.
  const tiles = figures.kind === "show" ? data : null;
  const categories = categoriesView(figures, data);
  const chart = yearChartView(figures, data);

  return (
    <>
      <Section
        id="home-stats"
        title="המספרים של החודש"
        description={tiles ? statsCaption(tiles.comparison, notSynced) : "\u00a0"}
      >
        {failed ? (
          <SectionError what="המספרים של החודש" onRetry={retry} retrying={retrying} />
        ) : tiles ? (
          <StatTiles data={tiles} comparedTo={comparedTo} notSynced={notSynced} />
        ) : (
          <StatTilesSkeleton />
        )}
      </Section>

      <div className="grid items-start gap-6 lg:grid-cols-2">
        <Section
          id="home-categories"
          title="לאן הלך הכסף"
          description="מדורג לפי הוצאה. קבוצה נפתחת לקטגוריות שלה."
          action={
            <Link
              href={reportsMonthHref(month)}
              className="text-body text-primary focus-visible:ring-ring/50 inline-flex min-h-11 items-center rounded-lg px-2 font-semibold outline-none hover:underline focus-visible:ring-3"
            >
              לדוחות
            </Link>
          }
        >
          {failed ? (
            <SectionError what="ההוצאות לפי קטגוריה" onRetry={retry} retrying={retrying} />
          ) : categories.kind === "wait" ? (
            <CategoryListSkeleton />
          ) : categories.kind === "unsynced" ? (
            <SectionNotSynced text={categories.text} />
          ) : (
            <CategoryList
              total={categories.total}
              rows={categories.rows}
              quiet={categories.quiet}
              quietLabel={
                running
                  ? `ב${monthName(previous)} היו הוצאות גם על אלה, החודש עוד לא:`
                  : `ב${monthName(previous)} היו הוצאות גם על אלה, ב${monthName(month)} לא:`
              }
              selectedIndex={categories.selectedIndex}
              comparedTo={comparedTo}
            />
          )}
        </Section>

        <Section
          id="home-year"
          title="12 חודשים"
          description="נכנס מול יצא. בחירת חודש עוברת אליו."
        >
          {failed ? (
            <SectionError what="שנים־עשר החודשים" onRetry={retry} retrying={retrying} />
          ) : chart.kind === "wait" ? (
            <YearChartSkeleton />
          ) : (
            <YearChart
              months={chart.months}
              slots={chart.slots}
              selected={month}
              range={range}
              onSelect={onSelect}
            />
          )}
        </Section>
      </div>
    </>
  );
});
