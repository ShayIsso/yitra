import { describe, it, expect } from "vitest";
import { buildGoalLadder, computeSavingsPool, distributeLadder, type LadderGoal } from "../ladder";
import {
  computeGoalProgress,
  monthOfCalendarDay,
  type MonthlyTransactions,
  type YearMonth,
} from "../progress";
import type { AnalyticsTransaction } from "@/lib/analytics";
import { readSuccessfulSyncs } from "@/lib/budgets";

const ym = (year: number, month: number): YearMonth => ({ year, month });

const income = (n: number): AnalyticsTransaction => ({ chargedAmount: n, categoryType: "income" });
const expense = (n: number): AnalyticsTransaction => ({
  chargedAmount: -n,
  categoryType: "expense",
});
const month = (y: number, m: number, txns: AnalyticsTransaction[]): MonthlyTransactions => ({
  month: ym(y, m),
  transactions: txns,
});

const goal = (over: Partial<LadderGoal> & Pick<LadderGoal, "id">): LadderGoal => ({
  opening: 0,
  target: 1000,
  startMonth: ym(2026, 1),
  targetMonth: null,
  ...over,
});

const now = ym(2026, 6);

describe("computeSavingsPool", () => {
  it("is cumulative Net Savings since the tracking-since month (one global stream)", () => {
    const monthly = [
      month(2026, 1, [income(5000), expense(3000)]),
      month(2026, 2, [income(5000), expense(2000)]),
    ];
    expect(computeSavingsPool(ym(2026, 1), ym(2026, 2), monthly)).toBe(5000);
  });

  it("keeps investment spend as pool money (deployment, not consumption)", () => {
    const monthly = [
      month(2026, 1, [income(5000), { chargedAmount: -3000, categoryType: "investment" }]),
    ];
    expect(computeSavingsPool(ym(2026, 1), ym(2026, 1), monthly)).toBe(5000);
  });

  it("excludes months before the tracking-since month", () => {
    const monthly = [
      month(2025, 12, [income(9999)]),
      month(2026, 1, [income(1000)]),
      month(2026, 2, [income(2000)]),
    ];
    expect(computeSavingsPool(ym(2026, 1), ym(2026, 2), monthly)).toBe(3000);
  });

  it("can be negative when the window's net savings is negative", () => {
    const monthly = [month(2026, 1, [income(1000), expense(4000)])];
    expect(computeSavingsPool(ym(2026, 1), ym(2026, 1), monthly)).toBe(-3000);
  });
});

describe("distributeLadder — top-down fill and spill", () => {
  it("fills the top rung first, spilling the remainder to the next", () => {
    const dist = distributeLadder(
      1000,
      [goal({ id: "a", target: 600 }), goal({ id: "b", target: 600 })],
      now,
      0,
    );
    expect(dist.rungs.map((r) => r.fill)).toEqual([600, 400]);
  });

  it("never advances the same shekel to two goals (one shared stream)", () => {
    const dist = distributeLadder(
      1000,
      [goal({ id: "a", target: 600 }), goal({ id: "b", target: 600 })],
      now,
      0,
    );
    const totalFill = dist.rungs.reduce((s, r) => s + r.fill, 0);
    expect(totalFill).toBe(1000);
    expect(totalFill).toBeLessThanOrEqual(1000);
  });

  it("reduces a rung's claim by its opening (per-goal head start)", () => {
    const dist = distributeLadder(500, [goal({ id: "a", target: 1000, opening: 800 })], now, 0);
    expect(dist.rungs[0].need).toBe(200);
    expect(dist.rungs[0].fill).toBe(200);
    expect(dist.rungs[0].current).toBe(1000);
    expect(dist.surplus).toBe(300);
  });
});

describe("distributeLadder — capped fill (never past 100%)", () => {
  it("caps a rung's current at its target and spills overflow to the next", () => {
    const dist = distributeLadder(
      1500,
      [goal({ id: "a", target: 1000 }), goal({ id: "b", target: 1000 })],
      now,
      0,
    );
    expect(dist.rungs[0].current).toBe(1000);
    expect(dist.rungs[0].fill).toBe(1000);
    expect(dist.rungs[1].fill).toBe(500);
    expect(dist.rungs[1].current).toBe(500);
  });

  it("never lets a rung's current exceed its target no matter how large the pool", () => {
    const dist = distributeLadder(1_000_000, [goal({ id: "a", target: 1000 })], now, 0);
    expect(dist.rungs[0].current).toBe(1000);
    expect(dist.rungs[0].fill).toBe(1000);
  });

  it("reports unallocated surplus only once the pool exceeds all needs", () => {
    const under = distributeLadder(800, [goal({ id: "a", target: 1000 })], now, 0);
    expect(under.surplus).toBe(0);

    const over = distributeLadder(1300, [goal({ id: "a", target: 1000 })], now, 0);
    expect(over.surplus).toBe(300);
  });
});

describe("distributeLadder — one-goal ladder ≡ Pure Primary", () => {
  // Distinct per-month net savings so window boundaries are observable.
  const monthly = [
    month(2026, 1, [income(1000)]),
    month(2026, 2, [income(2000)]),
    month(2026, 3, [income(500)]),
    month(2026, 4, [income(500)]),
    month(2026, 5, [income(500)]),
    month(2026, 6, [income(500)]),
  ];
  const opening = 500;
  const start = ym(2026, 3);
  const current = ym(2026, 6);
  const only = (target: number): LadderGoal => ({
    id: "solo",
    opening,
    target,
    startMonth: start,
    targetMonth: null,
  });

  it("equals computeGoalProgress exactly when tracking-since = the goal's start month (under target)", () => {
    const pool = computeSavingsPool(start, current, monthly);
    const dist = distributeLadder(pool, [only(100_000)], current, 0);
    const primary = computeGoalProgress(opening, start, current, monthly);

    expect(dist.rungs[0].current).toBe(primary.current);
    expect(dist.rungs[0].current).toBe(2500); // opening 500 + Net Savings Mar..Jun (2000)
  });

  it("diverges from Pure Primary by exactly the pre-start pool months when tracking-since ≠ start", () => {
    const trackingSince = ym(2026, 1); // two months earlier than the pace anchor
    const pool = computeSavingsPool(trackingSince, current, monthly);
    const dist = distributeLadder(pool, [only(100_000)], current, 0);
    const primary = computeGoalProgress(opening, start, current, monthly);

    // The ladder's pool window (Jan..Jun) includes Jan+Feb (3000) that the
    // pace-anchored Pure Primary window (Mar..Jun) does not — the fill counts
    // pool months, while the start month is now only a pace anchor.
    expect(dist.rungs[0].current).toBe(5500);
    expect(dist.rungs[0].current - primary.current).toBe(3000);
  });
});

describe("distributeLadder — negative pool retreats bottom-first", () => {
  it("empties the bottom rung before the top as the pool shrinks", () => {
    const goals = [goal({ id: "a", target: 1000 }), goal({ id: "b", target: 1000 })];

    // Pool below the bottom rung's cumulative need: top full, bottom partial.
    expect(distributeLadder(1200, goals, now, 0).rungs.map((r) => r.fill)).toEqual([1000, 200]);
    // Pool at the top rung's need: top full, bottom empty.
    expect(distributeLadder(1000, goals, now, 0).rungs.map((r) => r.fill)).toEqual([1000, 0]);
    // Pool below the top rung's need: top partial, bottom empty.
    expect(distributeLadder(400, goals, now, 0).rungs.map((r) => r.fill)).toEqual([400, 0]);
  });

  it("gives every rung zero fill when the pool is negative", () => {
    const goals = [goal({ id: "a", target: 1000 }), goal({ id: "b", target: 1000 })];
    const dist = distributeLadder(-500, goals, now, 0);
    expect(dist.rungs.map((r) => r.fill)).toEqual([0, 0]);
    expect(dist.rungs.map((r) => r.current)).toEqual([0, 0]);
    expect(dist.surplus).toBe(0);
  });
});

describe("distributeLadder — reorder recomputes statelessly", () => {
  it("depends only on the given order, not on any stored attribution", () => {
    const a = goal({ id: "a", target: 600 });
    const b = goal({ id: "b", target: 600 });

    const abOrder = distributeLadder(1000, [a, b], now, 0);
    expect(abOrder.rungs.find((r) => r.id === "a")!.fill).toBe(600);
    expect(abOrder.rungs.find((r) => r.id === "b")!.fill).toBe(400);

    const baOrder = distributeLadder(1000, [b, a], now, 0);
    expect(baOrder.rungs.find((r) => r.id === "b")!.fill).toBe(600);
    expect(baOrder.rungs.find((r) => r.id === "a")!.fill).toBe(400);
  });
});

describe("distributeLadder — vacation scenario (fold arithmetic)", () => {
  it("leaves the rungs below unchanged when a completed goal is archived and its money spent", () => {
    const completed = goal({ id: "vac", target: 1000 });
    const below = goal({ id: "car", target: 5000 });

    // Before: completed goal fully funded, "car" gets the remainder.
    const before = distributeLadder(1500, [completed, below], now, 0);
    expect(before.rungs.find((r) => r.id === "vac")!.fill).toBe(1000);
    expect(before.rungs.find((r) => r.id === "car")!.fill).toBe(500);

    // After archiving "vac" (out of the ladder) AND spending its ₪1000 (pool
    // drops by 1000): the only remaining rung sees exactly what it had.
    const after = distributeLadder(500, [below], now, 0);
    expect(after.rungs.find((r) => r.id === "car")!.fill).toBe(500);
  });
});

describe("distributeLadder — pace verdict rides on the ended-months fill", () => {
  const top = goal({ id: "top", target: 1000, targetMonth: ym(2026, 12) });
  const low = goal({ id: "low", target: 1000, targetMonth: ym(2026, 12) });
  const verdictOf = (dist: ReturnType<typeof distributeLadder>, id: string) =>
    dist.rungs.find((r) => r.id === id)!.paceVerdict;

  it("folds the ended-months pool the same way to judge each rung", () => {
    // A low rung starved by the ended-months pool reads behind while the top fills.
    const dist = distributeLadder(1000, [top, low], ym(2026, 6), 1000);
    expect(verdictOf(dist, "top")).toBe("ahead-or-on-pace");
    expect(verdictOf(dist, "low")).toBe("behind-pace");
  });

  it("ignores today's pool for the verdict but shows it as the fill", () => {
    const dipped = distributeLadder(0, [top, low], ym(2026, 6), 2000);
    expect(dipped.rungs.map((r) => r.fill)).toEqual([0, 0]);
    expect([verdictOf(dipped, "top"), verdictOf(dipped, "low")]).toEqual([
      "ahead-or-on-pace",
      "ahead-or-on-pace",
    ]);

    const risen = distributeLadder(2000, [top, low], ym(2026, 6), 1000);
    expect(risen.rungs.map((r) => r.fill)).toEqual([1000, 1000]);
    expect(verdictOf(risen, "low")).toBe("behind-pace");
  });

  it("reads a rung in its start month on pace with nothing pooled by last month's end", () => {
    const fresh = goal({
      id: "fresh",
      target: 1000,
      startMonth: ym(2026, 6),
      targetMonth: ym(2026, 12),
    });
    const dist = distributeLadder(0, [fresh], ym(2026, 6), 0);
    expect(dist.rungs[0]).toMatchObject({ expected: 0, paceVerdict: "ahead-or-on-pace" });
  });

  it("is no-deadline for an open-ended rung regardless of fill", () => {
    const open = goal({ id: "a", target: 1000, targetMonth: null });
    expect(distributeLadder(100, [open], now, 100).rungs[0].paceVerdict).toBe("no-deadline");
    expect(distributeLadder(100, [open], now, -500).rungs[0].paceVerdict).toBe("no-deadline");
  });
});

describe("buildGoalLadder — pace judged on the fill at the end of the last ended month", () => {
  // Invented: ₪12,000 over Jan→Dec 2026 (₪1,000 a month), tracking since the
  // start month. Each month spends ₪450 on its 2nd and earns ₪1,450 on its
  // 10th, so the pool dips below last month's close until salary day.
  const start = ym(2026, 1);
  const deadline = ym(2026, 12);
  const savingsGoal = (targetMonth: YearMonth | null): LadderGoal => ({
    id: "g",
    opening: 0,
    target: 12_000,
    startMonth: start,
    targetMonth,
  });

  type Row = { date: string; amount: number };
  const lastDayOf = (m: YearMonth) => new Date(Date.UTC(m.year, m.month, 0)).getUTCDate();
  const isoDay = (m: YearMonth, d: number) =>
    `${m.year}-${String(m.month).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const monthsFrom = (first: YearMonth, count: number): YearMonth[] =>
    Array.from({ length: count }, (_, i) => {
      const index = first.month - 1 + i;
      return ym(first.year + Math.floor(index / 12), (index % 12) + 1);
    });
  const everyDay = (m: YearMonth) =>
    Array.from({ length: lastDayOf(m) }, (_, i) => isoDay(m, i + 1));
  const checkedDays = (m: YearMonth) => [1, 2, 9, 10, 14, lastDayOf(m)].map((d) => isoDay(m, d));

  const monthRows = (m: YearMonth, salary = 1450): Row[] => [
    { date: isoDay(m, 2), amount: -450 },
    { date: isoDay(m, 10), amount: salary },
  ];
  const onRateRows = monthsFrom(start, 24).flatMap((m) => monthRows(m));

  /** Rows dated on or before `day`, grouped by month the way the goals store loads them. */
  const monthlyOn = (rows: Row[], day: string): MonthlyTransactions[] => {
    const byMonth = new Map<string, AnalyticsTransaction[]>();
    for (const r of rows.filter((row) => row.date <= day)) {
      const key = r.date.slice(0, 7);
      const txn = r.amount >= 0 ? income(r.amount) : expense(-r.amount);
      byMonth.set(key, [...(byMonth.get(key) ?? []), txn]);
    }
    return [...byMonth].map(([key, txns]) => ({
      month: monthOfCalendarDay(`${key}-01`),
      transactions: txns,
    }));
  };

  /** Every institution synced on `day` itself, so the months before it are complete. */
  const rungOnDay = (
    rows: Row[],
    day: string,
    targetMonth: YearMonth | null = deadline,
    trackingSince: YearMonth | null = start,
  ) =>
    buildGoalLadder({
      trackingSince,
      currentMonth: monthOfCalendarDay(day),
      monthly: monthlyOn(rows, day),
      goals: [savingsGoal(targetMonth)],
      oldestSync: new Date(`${day}T09:00:00Z`),
    }).rungs[0];

  const verdicts = (rows: Row[], days: string[]) =>
    days.map((day) => ({ day, verdict: rungOnDay(rows, day).paceVerdict }));
  const all = (days: string[], verdict: string) => days.map((day) => ({ day, verdict }));

  it("reads an on-rate saver who spends before salary day on pace on every checked day, start to deadline", () => {
    const days = monthsFrom(start, 12).flatMap(checkedDays);
    expect(verdicts(onRateRows, days)).toEqual(all(days, "ahead-or-on-pace"));
  });

  it("expects the full target once the deadline month has ended", () => {
    expect(rungOnDay(onRateRows, "2027-01-01")).toMatchObject({
      expected: 12_000,
      current: 12_000,
      paceVerdict: "ahead-or-on-pace",
    });
  });

  describe("a saver one month short (no April rows) who catches up with ₪1,000 extra in June", () => {
    const rows = monthsFrom(start, 24).flatMap((m) => {
      if (m.year === 2026 && m.month === 4) return [];
      return monthRows(m, m.year === 2026 && m.month === 6 ? 2450 : 1450);
    });

    it("reads on pace through April", () => {
      const days = everyDay(ym(2026, 4));
      expect(verdicts(rows, days)).toEqual(all(days, "ahead-or-on-pace"));
    });

    it("reads behind on every day of May, after May's salary lands too", () => {
      const days = everyDay(ym(2026, 5));
      expect(verdicts(rows, days)).toEqual(all(days, "behind-pace"));
    });

    it("reads behind through June, the month it catches up, and on pace from the 1st of July", () => {
      const june = everyDay(ym(2026, 6));
      expect(verdicts(rows, june)).toEqual(all(june, "behind-pace"));
      const later = monthsFrom(ym(2026, 7), 6).flatMap(checkedDays);
      expect(verdicts(rows, later)).toEqual(all(later, "ahead-or-on-pace"));
    });
  });

  it("shows fill and current from the pool through today, not the ended-month pool", () => {
    expect(rungOnDay(onRateRows, "2026-06-01")).toMatchObject({
      need: 12_000,
      fill: 5000,
      current: 5000,
      expected: 5000,
    });
    expect(rungOnDay(onRateRows, "2026-06-02")).toMatchObject({
      fill: 4550,
      current: 4550,
      expected: 5000,
      paceVerdict: "ahead-or-on-pace",
    });
    expect(rungOnDay(onRateRows, "2026-06-10")).toMatchObject({ fill: 6000, current: 6000 });
  });

  it("stays no-deadline without a target month, with the same fill", () => {
    expect(rungOnDay(onRateRows, "2026-06-02", null)).toMatchObject({
      fill: 4550,
      current: 4550,
      expected: null,
      paceVerdict: "no-deadline",
    });
  });

  it("reads behind, like the no-tracking path, when tracking starts this month after the goal's start", () => {
    expect(rungOnDay(onRateRows, "2026-06-02", deadline, ym(2026, 6))).toMatchObject({
      fill: 0,
      current: 0,
      expected: 5000,
      paceVerdict: "behind-pace",
    });
    expect(rungOnDay(onRateRows, "2026-06-02", deadline, null)).toMatchObject({
      fill: 0,
      expected: 5000,
      paceVerdict: "behind-pace",
    });
  });
});

describe("buildGoalLadder — verdict withheld until the last ended month is fully synced", () => {
  // Invented: ₪12,000 over Jan→Dec 2026 (₪1,000 a month), tracking since the
  // start month. Each month spends ₪450 on its 2nd and is paid ₪1,450 on its
  // last day, so a month synced before its last day is missing its salary.
  const start = ym(2026, 1);
  const savingsGoal = (over: Partial<LadderGoal> = {}): LadderGoal => ({
    id: "g",
    opening: 0,
    target: 12_000,
    startMonth: start,
    targetMonth: ym(2026, 12),
    ...over,
  });

  const lastDayOf = (m: YearMonth) => new Date(Date.UTC(m.year, m.month, 0)).getUTCDate();
  const isoDay = (m: YearMonth, d: number) =>
    `${m.year}-${String(m.month).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const rows = Array.from({ length: 10 }, (_, i) => ym(2026, i + 1)).flatMap((m) => [
    { date: isoDay(m, 2), amount: -450 },
    { date: isoDay(m, lastDayOf(m)), amount: 1450 },
  ]);

  /** The ladder on `today` with what the oldest sync stored: rows dated through `storedThrough`. */
  const ladderOn = (
    today: string,
    oldestSync: Date | null,
    storedThrough: string,
    goal: LadderGoal = savingsGoal(),
    trackingSince: YearMonth | null = start,
  ) => {
    const byMonth = new Map<string, AnalyticsTransaction[]>();
    for (const r of rows.filter((row) => row.date <= storedThrough)) {
      const key = r.date.slice(0, 7);
      const txn = r.amount >= 0 ? income(r.amount) : expense(-r.amount);
      byMonth.set(key, [...(byMonth.get(key) ?? []), txn]);
    }
    return buildGoalLadder({
      trackingSince,
      currentMonth: monthOfCalendarDay(today),
      monthly: [...byMonth].map(([key, txns]) => ({
        month: monthOfCalendarDay(`${key}-01`),
        transactions: txns,
      })),
      goals: [goal],
      oldestSync,
    }).rungs[0];
  };

  const sep28 = new Date("2026-09-28T07:00:00Z");
  const oct2 = new Date("2026-10-02T07:00:00Z");

  it("withholds the verdict on Oct 1 while the oldest sync, Sep 28, is missing September's last days", () => {
    expect(ladderOn("2026-10-01", sep28, "2026-09-28")).toMatchObject({
      fill: 7550,
      current: 7550,
      expected: 9000,
      paceVerdict: "withheld",
    });
  });

  it("gives the verdict once a sync on Oct 2 covers September", () => {
    expect(ladderOn("2026-10-02", oct2, "2026-10-02")).toMatchObject({
      expected: 9000,
      paceVerdict: "ahead-or-on-pace",
    });
  });

  it("counts a sync at 00:30 Israel time on Oct 1 (Sep 30 in UTC) as covering September", () => {
    const justAfterMidnight = new Date("2026-09-30T21:30:00Z");
    expect(ladderOn("2026-10-01", justAfterMidnight, "2026-09-30").paceVerdict).toBe(
      "ahead-or-on-pace",
    );
  });

  it("names the month it judged: the one before the current month, across the year", () => {
    const ladder = buildGoalLadder({
      trackingSince: start,
      currentMonth: ym(2027, 1),
      monthly: [],
      goals: [savingsGoal()],
      oldestSync: null,
    });
    expect(ladder.lastEndedMonth).toEqual(ym(2026, 12));
  });

  it("withholds the verdict with no successful sync at all", () => {
    expect(ladderOn("2026-10-01", null, "2026-09-30").paceVerdict).toBe("withheld");
  });

  it("withholds the verdict without a tracking-since month too", () => {
    expect(ladderOn("2026-10-01", sep28, "2026-09-28", savingsGoal(), null).paceVerdict).toBe(
      "withheld",
    );
  });

  it("reads a goal in its start month on pace, synced or not", () => {
    const fresh = savingsGoal({ startMonth: ym(2026, 10), targetMonth: ym(2027, 9) });
    for (const oldestSync of [sep28, null, oct2]) {
      expect(ladderOn("2026-10-01", oldestSync, "2026-09-28", fresh)).toMatchObject({
        expected: 0,
        paceVerdict: "ahead-or-on-pace",
      });
    }
  });

  it("reads a goal whose start month is still ahead on pace, synced or not", () => {
    const later = savingsGoal({ startMonth: ym(2026, 11), targetMonth: ym(2027, 9) });
    for (const oldestSync of [sep28, null]) {
      expect(ladderOn("2026-10-01", oldestSync, "2026-09-28", later).paceVerdict).toBe(
        "ahead-or-on-pace",
      );
    }
  });

  it("stays no-deadline without a target month, synced or not", () => {
    const open = savingsGoal({ targetMonth: null });
    for (const oldestSync of [sep28, null]) {
      expect(ladderOn("2026-10-01", oldestSync, "2026-09-28", open)).toMatchObject({
        expected: null,
        paceVerdict: "no-deadline",
      });
    }
  });

  describe("read through the shared oldest successful sync", () => {
    const syncedOn = (successes: { bank: string; finishedAt: Date }[]) =>
      readSuccessfulSyncs({
        async credentialBankTypes() {
          return ["discount", "max", "visaCal"];
        },
        async lastRecordedSuccessPerBank() {
          return successes;
        },
        async firstRecordedSuccessAt() {
          return new Date(Math.min(...successes.map((s) => s.finishedAt.getTime())));
        },
        async syncRunningSince() {
          return null;
        },
      });

    it("is not withheld by a connected bank that never succeeded", async () => {
      const { oldest } = await syncedOn([
        { bank: "discount", finishedAt: oct2 },
        { bank: "max", finishedAt: oct2 },
      ]);
      expect(ladderOn("2026-10-02", oldest, "2026-10-02").paceVerdict).toBe("ahead-or-on-pace");
    });

    it("is withheld by a connected bank whose last success predates September's end", async () => {
      const { oldest } = await syncedOn([
        { bank: "discount", finishedAt: oct2 },
        { bank: "max", finishedAt: sep28 },
      ]);
      expect(ladderOn("2026-10-02", oldest, "2026-10-02").paceVerdict).toBe("withheld");
    });
  });
});

describe("buildGoalLadder — no active goals", () => {
  it("returns no rungs, an empty pool and the month before the current one, tracked or not", () => {
    for (const trackingSince of [null, ym(2026, 1)]) {
      for (const oldestSync of [null, new Date("2026-10-02T07:00:00Z")]) {
        expect(
          buildGoalLadder({
            trackingSince,
            currentMonth: ym(2026, 10),
            monthly: [],
            goals: [],
            oldestSync,
          }),
        ).toEqual({ pool: 0, rungs: [], surplus: 0, lastEndedMonth: ym(2026, 9) });
      }
    }
  });

  it("names December of the year before in January", () => {
    expect(
      buildGoalLadder({
        trackingSince: null,
        currentMonth: ym(2027, 1),
        monthly: [],
        goals: [],
        oldestSync: null,
      }).lastEndedMonth,
    ).toEqual(ym(2026, 12));
  });
});

describe("buildGoalLadder — a goal whose opening already covers its target is reached (#402)", () => {
  // Invented: the ticket's example, ₪3,000 opening against a ₪2,000 target by
  // June 2027, started September 2026, beside a ₪5,000 goal with no opening.
  const covered = goal({
    id: "covered",
    opening: 3000,
    target: 2000,
    startMonth: ym(2026, 9),
    targetMonth: ym(2027, 6),
  });
  const below = goal({ id: "below", target: 5000, startMonth: ym(2026, 9), targetMonth: null });

  const ladderIn = (
    currentMonth: YearMonth,
    goals: LadderGoal[],
    oldestSync: Date | null = new Date(Date.UTC(currentMonth.year, currentMonth.month - 1, 2, 7)),
    monthly: MonthlyTransactions[] = [],
  ) => buildGoalLadder({ trackingSince: ym(2026, 9), currentMonth, monthly, goals, oldestSync });

  it("reads reached, not behind, in its start month, before it and every month to the deadline and after", () => {
    const months = [ym(2026, 8), ym(2026, 9), ym(2026, 11), ym(2027, 6), ym(2027, 8)];
    expect(months.map((m) => ladderIn(m, [covered]).rungs[0].paceVerdict)).toEqual(
      months.map(() => "reached"),
    );
  });

  it("reads reached with the target equal to the opening", () => {
    const even = { ...covered, opening: 2000 };
    expect(ladderIn(ym(2026, 9), [even]).rungs[0].paceVerdict).toBe("reached");
  });

  it("reads reached in place of a withheld verdict while the last ended month is not fully synced", () => {
    expect(ladderIn(ym(2026, 11), [covered], null).rungs[0].paceVerdict).toBe("reached");
  });

  it("reads reached without a target month too", () => {
    const open = { ...covered, targetMonth: null };
    expect(ladderIn(ym(2026, 11), [open]).rungs[0].paceVerdict).toBe("reached");
  });

  it("shows full at its target and leaves the whole pool to the rungs below", () => {
    const monthly = [month(2026, 9, [income(1000)])];
    const ladder = ladderIn(ym(2026, 11), [covered, below], undefined, monthly);
    expect(ladder.rungs[0]).toMatchObject({ need: 0, fill: 0, current: 2000, target: 2000 });
    expect(ladder.rungs[1]).toMatchObject({ need: 5000, fill: 1000, paceVerdict: "no-deadline" });
    expect(ladder.surplus).toBe(0);
  });

  it("keeps a goal the pool filled to its target on its pace verdict, withheld included", () => {
    const filled = goal({
      id: "filled",
      target: 1000,
      startMonth: ym(2026, 9),
      targetMonth: ym(2027, 6),
    });
    const monthly = [month(2026, 9, [income(1000)])];
    expect(ladderIn(ym(2026, 11), [filled], undefined, monthly).rungs[0]).toMatchObject({
      current: 1000,
      paceVerdict: "ahead-or-on-pace",
    });
    expect(ladderIn(ym(2026, 11), [filled], null, monthly).rungs[0].paceVerdict).toBe("withheld");
  });
});
