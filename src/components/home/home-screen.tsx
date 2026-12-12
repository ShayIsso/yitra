"use client";

import * as React from "react";
import dynamic from "next/dynamic";
import { useRouter, useSearchParams } from "next/navigation";
import { monthKey } from "@/components/reports/format";
import { useSyncStream, type SyncStreamState } from "@/components/sync-stream";
import { useOtpPrompt } from "@/components/use-otp-prompt";
import type { MonthlyTargetsData } from "@/lib/budgets";
import type { Category } from "@/lib/categories";
import { israelCalendarDay } from "@/lib/calendar";
import { cn } from "@/lib/utils";
import type { SyncRunSummary } from "@/lib/sync/runs";
import { firstSyncRunEnded, runsSignature } from "./first-sync-watch";
import { FreshnessIndicator } from "./freshness-indicator";
import { homeFreshness } from "./freshness";
import { CONNECTION_LOST, FirstSyncHero, type HomeBank } from "./first-sync-hero";
import {
  ActiveBody,
  ClosedBody,
  NoConnectionBody,
  NoTargetBody,
  ThinHistoryBody,
} from "./hero-states";
import { ForecastChart, HeroForecast } from "./forecast-chart";
import { forecastView, type ForecastView } from "./forecast-view";
import { HeroBodySkeleton, HeroColumns, HeroError, MonthHero } from "./month-hero";
import { InsightsSection } from "./insights/insights-section";
import { useMonthLoad } from "./month-load";
import { MonthNav } from "./month-nav";
import { HomeSections } from "./sections/home-sections";
import {
  HOME_MONTH_PARAM,
  homeHref,
  isBrowsable,
  parseMonthParam,
  sameMonth,
  shiftMonth,
  type HomeMonth,
  type MonthRange,
} from "./month";
import { monthSyncFact, syncedAsOf, type OutlookResponse } from "./outlook-view";
import { HomeTrends } from "./trends/home-trends";

// Both dialogs open on demand only, so they stay out of the home route's first load.
const OtpSheet = dynamic(() => import("@/components/sync-otp-sheet").then((m) => m.OtpSheet), {
  ssr: false,
});
const TargetDialog = dynamic(() => import("./target-dialog"), { ssr: false });

/**
 * While a first sync this tab doesn't drive is running, the cheap
 * last-run-per-bank read is polled this often; the outlook (about ten DB
 * reads) is re-read only when that moves, or every SAFETY_TICKS polls in
 * case the run ends without a run row changing (a categorization backfill
 * holds the same claim).
 */
const FIRST_SYNC_POLL_MS = 4000;
const FIRST_SYNC_SAFETY_TICKS = 8;

/** One empty list, so the memoized sections see a stable prop until the runs arrive. */
const NO_RUNS: SyncRunSummary[] = [];

/** Keeps "updated 5 minutes ago" and staleness moving while the page stays open. */
const CLOCK_TICK_MS = 60_000;

async function readJson<T>(url: string, signal: AbortSignal): Promise<T> {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(String(res.status));
  return res.json() as Promise<T>;
}

type MonthOutlookLoad = { month: HomeMonth; outlook: OutlookResponse };

/**
 * The home screen (#317): month navigation, the month-outlook hero and, below
 * it, the sections later home tickets replace. The selected month lives in the
 * URL (`/?month=YYYY-MM`); it changes through `history.pushState`, which the
 * App Router syncs into `useSearchParams` without a server round trip, so a
 * month switch is instant and back/forward walk the months.
 */
export function HomeScreen({
  range: rangeProp,
  categories,
  banks,
  hasTransactions,
}: {
  /**
   * From the first month with data to the current one on the home calendar
   * day, decided by the server so SSR and hydration agree.
   */
  range: MonthRange;
  categories: Category[];
  /** Connected institutions (the registry still knows them), in sync order. */
  banks: HomeBank[];
  /** Any transaction is stored; decided by the server, re-read by `router.refresh()`. */
  hasTransactions: boolean;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  // By value: `router.refresh()` re-renders the page and hands new objects.
  const { year: firstYear, month: firstMonth } = rangeProp.first;
  const { year: currentYear, month: currentMonth } = rangeProp.current;
  const range = React.useMemo<MonthRange>(
    () => ({
      first: { year: firstYear, month: firstMonth },
      current: { year: currentYear, month: currentMonth },
    }),
    [firstYear, firstMonth, currentYear, currentMonth],
  );
  const param = searchParams.get(HOME_MONTH_PARAM);
  const month = React.useMemo(() => parseMonthParam(param, range), [param, range]);
  const key = monthKey(month);

  /** Bumped whenever the data under the screen changed: a sync settled, a target was saved. */
  const [version, setVersion] = React.useState(0);
  /** Re-reads the outlook alone: a retry, or a poll while a first sync runs elsewhere. */
  const [outlookNudge, setOutlookNudge] = React.useState(0);
  /** Re-reads everything but the outlook: it just answered that a run elsewhere ended. */
  const [sectionsNudge, setSectionsNudge] = React.useState(0);
  /**
   * The data generation (`Generation` in month-load): raised by every bump
   * that makes the sections re-read, never by `outlookNudge` or a section's
   * retry. The ref is raised where the state is, so an outlook answer that
   * lands in the same batch as a bump is tagged with the new generation.
   */
  const generation = version + sectionsNudge;
  const generationRef = React.useRef(0);
  const bumpVersion = React.useCallback(() => {
    generationRef.current += 1;
    setVersion((v) => v + 1);
  }, []);
  const [runs, setRuns] = React.useState<SyncRunSummary[] | null>(null);
  /** The monthly targets as the sections last read them; the target dialog writes them back. */
  const [targets, setTargets] = React.useState<MonthlyTargetsData | null>(null);
  /** The client clock, read only after mount (bug #193: no clock in the SSR path). */
  const [nowMs, setNowMs] = React.useState<number | null>(null);
  const [targetOpen, setTargetOpen] = React.useState(false);

  // The shell's pending-reconciliation badge and the month floor are server-rendered.
  const refreshServer = React.useCallback(() => router.refresh(), [router]);

  /** The last outlook answer, to see a first sync driven elsewhere end. */
  const lastOutlookRef = React.useRef<OutlookResponse | null>(null);
  const liveRef = React.useRef(false);
  const outlook = useMonthLoad<MonthOutlookLoad>(
    key,
    `${version}:${outlookNudge}`,
    async (signal) => {
      const data = await readJson<OutlookResponse>(
        `/api/month-outlook?year=${month.year}&month=${month.month}`,
        signal,
      );
      // Ages are measured from when the figures arrived, never from a render.
      setNowMs(Date.now());
      // A first sync driven elsewhere just ended: what it imported is new to
      // the sections and the runs too, as after a stream of our own (which
      // re-reads through `onSettled` instead, hence the live check). Global,
      // not per month, so an answer later dropped as stale still tells it.
      if (!liveRef.current && firstSyncRunEnded(lastOutlookRef.current, data)) {
        generationRef.current += 1;
        setSectionsNudge((n) => n + 1);
        refreshServer();
      }
      lastOutlookRef.current = data;
      return { month, outlook: data };
    },
    { read: () => generationRef.current, at: "answer" },
  );

  const sync = useSyncStream({
    // Every outcome re-reads: a run that dropped mid-way kept what it
    // imported, and a refused start means a run is live elsewhere, which the
    // outlook's progress (and its polling) shows.
    onSettled: () => {
      lastOutlookRef.current = null;
      bumpVersion();
      refreshServer();
    },
  });
  const stream = sync.state;
  const otp = useOtpPrompt(banks, stream, sync);
  const live = stream.starting || stream.syncing;
  React.useEffect(() => {
    liveRef.current = live;
  });

  React.useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), CLOCK_TICK_MS);
    return () => clearInterval(timer);
  }, []);

  React.useEffect(() => {
    const controller = new AbortController();
    readJson<SyncRunSummary[]>("/api/sync-runs", controller.signal)
      .then(setRuns)
      .catch(() => {
        // Unknown, not "hide": freshness falls back to the outlook's own
        // staleness and onboarding to its balances; the next re-read retries.
        if (!controller.signal.aborted) setRuns((known) => known ?? []);
      });
    return () => controller.abort();
  }, [version, sectionsNudge]);

  const shown = outlook.data && nowMs !== null ? { ...outlook.data, nowMs } : null;
  const data = shown?.outlook ?? null;
  // The last known outlook decides, so a failed re-read never ends the watch.
  const firstSyncElsewhere = data?.state === "first-sync" && data.progress.running && !live;
  const runsRef = React.useRef(runs);
  React.useEffect(() => {
    runsRef.current = runs;
  });

  React.useEffect(() => {
    if (!firstSyncElsewhere) return;
    const controller = new AbortController();
    let seen = runsRef.current ? runsSignature(runsRef.current) : null;
    let ticks = 0;
    const timer = setInterval(() => {
      ticks += 1;
      const safety = ticks % FIRST_SYNC_SAFETY_TICKS === 0;
      readJson<SyncRunSummary[]>("/api/sync-runs", controller.signal)
        .then((next) => {
          const signature = runsSignature(next);
          if (signature === seen && !safety) return;
          seen = signature;
          setRuns(next);
          setOutlookNudge((n) => n + 1);
        })
        // A failed poll leaves the runs as they were; a safety tick still re-reads the outlook.
        .catch(() => {
          if (safety && !controller.signal.aborted) setOutlookNudge((n) => n + 1);
        });
    }, FIRST_SYNC_POLL_MS);
    return () => {
      clearInterval(timer);
      controller.abort();
    };
  }, [firstSyncElsewhere]);

  const select = React.useCallback(
    (next: HomeMonth) => {
      if (!isBrowsable(next, range) || sameMonth(next, month)) return;
      window.history.pushState(null, "", homeHref(next, range.current));
    },
    [range, month],
  );

  const codeBank = otp.institution?.bankType ?? null;

  function startSync() {
    otp.reopen();
    void sync.start();
  }

  const freshness = homeFreshness({
    runs: runs ?? [],
    ...syncedAsOf(data),
    nowMs,
    live: { syncing: live, codeBank },
  });

  const welcoming = data?.state === "no-connection" || data?.state === "first-sync";
  // The sections load from the start, beside the outlook, but are drawn only
  // once it has answered and isn't a first-run state: nothing flashes for a
  // new user, and sections appended under a settled hero shift nothing.
  // And once the runs are known (or known unknown), so the onboarding card
  // above the sections never lands after them and pushes them down.
  const answered = (outlook.data !== null || outlook.failed) && runs !== null;
  /** The outlook failed for the month shown: the hero shows its error, the chart nothing. */
  const outlookFailed = outlook.failed && !outlook.current;
  const busy = outlook.pending && !outlook.current && !outlook.failed && shown !== null;
  const forecast =
    shown?.outlook.state === "active" || shown?.outlook.state === "thin-history"
      ? shown.outlook
      : null;
  /** From `lg` an active month with a projection draws its forecast in the hero, not a card. */
  const heroForecast =
    shown?.outlook.state === "active" ? forecastView(shown.outlook, shown.month) : null;
  const sectionsShown = answered && !welcoming;
  const syncFact = monthSyncFact(outlook);
  const sectionsKey = `${version}:${sectionsNudge}`;
  const homeDay = nowMs === null ? null : israelCalendarDay(new Date(nowMs));

  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <h1 className="text-headline font-bold">לוח בקרה</h1>
        <MonthNav selected={month} range={range} onSelect={select} />
      </header>

      <MonthHero
        month={month}
        busy={busy}
        onStep={(delta) => select(shiftMonth(month, delta))}
        indicator={
          !welcoming && (
            <FreshnessIndicator
              freshness={freshness}
              onSyncNow={startSync}
              onEnterCode={otp.reopen}
            />
          )
        }
      >
        {outlookFailed ? (
          <HeroError retrying={outlook.pending} onRetry={() => setOutlookNudge((n) => n + 1)} />
        ) : shown === null ? (
          <HeroBodySkeleton />
        ) : (
          // Keyed by month and state: the entrance plays when the content is
          // new, never on a refetch of the same month (ADR-0015 "Motion").
          <div key={`${monthKey(shown.month)}:${shown.outlook.state}`} className="enter">
            <HeroBody
              shown={shown}
              forecast={heroForecast}
              busy={busy}
              banks={banks}
              stream={stream}
              onStartSync={startSync}
              onEnterCode={otp.reopen}
              onSetTarget={() => setTargetOpen(true)}
            />
          </div>
        )}
      </MonthHero>

      {live && !welcoming && (
        <p role="status" className="text-muted-foreground text-body -mt-3">
          מסנכרן את החשבונות. השאירו את הדף פתוח עד שהסנכרון יסתיים.
        </p>
      )}
      {!welcoming && (stream.refusal || stream.connectionError) && (
        <p role="status" className="text-muted-foreground text-body -mt-3">
          {stream.refusal ?? CONNECTION_LOST}
        </p>
      )}

      {shown && forecast && !outlookFailed && (
        <div key={monthKey(shown.month)} className={cn("enter", heroForecast && "lg:hidden")}>
          <ForecastChart outlook={forecast} month={shown.month} busy={busy} />
        </div>
      )}

      {banks.length > 0 && (
        <InsightsSection month={month} refreshKey={sectionsKey} visible={sectionsShown} />
      )}

      {/* No trend sections of ₪0 before anything is stored: a connected bank
          that never imported anything gets the sections' onboarding instead. */}
      {banks.length > 0 && hasTransactions && (
        <HomeTrends
          month={month}
          range={range}
          refreshKey={sectionsKey}
          visible={sectionsShown}
          syncFact={syncFact}
          generation={generation}
          outlookGeneration={outlook.dataGeneration}
          onSelect={select}
        />
      )}

      {banks.length > 0 && (
        <HomeSections
          categories={categories}
          month={month}
          refreshKey={sectionsKey}
          visible={sectionsShown}
          lastSyncRuns={runs ?? NO_RUNS}
          onMonthlyTargets={setTargets}
          today={homeDay}
          syncFact={syncFact}
          generation={generation}
          outlookGeneration={outlook.dataGeneration}
        />
      )}

      {otp.sheet && <OtpSheet {...otp.sheet} />}

      {targetOpen && shown && (data?.state === "no-target" || data?.state === "thin-history") && (
        <TargetDialog
          month={shown.month}
          suggested={data.state === "no-target" ? data.suggestedTarget : null}
          usualMonth={data.state === "no-target" ? data.usualMonth : null}
          knownTargets={targets}
          onClose={() => setTargetOpen(false)}
          onSaved={() => {
            setTargetOpen(false);
            bumpVersion();
          }}
        />
      )}
    </div>
  );
}

/** The hero's body for the outlook state shown. */
function HeroBody({
  shown,
  forecast,
  busy,
  banks,
  stream,
  onStartSync,
  onEnterCode,
  onSetTarget,
}: {
  shown: MonthOutlookLoad & { nowMs: number };
  /** The active month's forecast, or null when it has none (thin history keeps a single column). */
  forecast: ForecastView | null;
  busy: boolean;
  banks: HomeBank[];
  stream: SyncStreamState;
  onStartSync: () => void;
  onEnterCode: () => void;
  onSetTarget: () => void;
}) {
  const { outlook: o, month, nowMs } = shown;
  switch (o.state) {
    case "no-connection":
      return <NoConnectionBody />;
    case "first-sync":
      return (
        <FirstSyncHero
          outlook={o}
          banks={banks}
          stream={stream}
          onStart={onStartSync}
          onEnterCode={onEnterCode}
        />
      );
    case "no-target":
      return <NoTargetBody outlook={o} month={month} nowMs={nowMs} onSetTarget={onSetTarget} />;
    case "thin-history":
      return <ThinHistoryBody outlook={o} month={month} nowMs={nowMs} onSetTarget={onSetTarget} />;
    case "active":
      return forecast === null ? (
        <ActiveBody outlook={o} month={month} nowMs={nowMs} />
      ) : (
        <HeroColumns
          start={<ActiveBody outlook={o} month={month} nowMs={nowMs} />}
          end={<HeroForecast view={forecast} busy={busy} />}
        />
      );
    case "closed":
      return <ClosedBody outlook={o} month={month} nowMs={nowMs} />;
  }
}
