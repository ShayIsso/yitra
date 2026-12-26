/**
 * #353: the three home surfaces that say what recurring is still due this
 * month — the month outlook (the hero's קבועים), the recurring insight card
 * and the upcoming section's "עוד החודש" group — read one rule, so over the
 * same data they show the same charges, count and subtotal. Each world runs
 * through all three real entry points; only the DB reads are faked. They and
 * home's attention count also agree on which charges are late (#400), which
 * hangs on the one read of the oldest successful sync.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  SYNC_DAY_WORLDS,
  WORLDS,
  debit,
  decemberNeverSynced,
  decemberOneBankBehind,
  decemberSynced,
  decemberSyncedAfterMidnight,
  decemberUnsynced,
  evidenceOf,
  listedAfterMonthEnd,
  listedAheadOnDecember14,
  monthRows,
  monthAfterPaidAnotherWay,
  octoberOneBankSinceAugust,
  octoberStaleSinceAugust,
  octoberSyncedWithoutSeptember,
  paidAfterTheMonth,
  paidAnotherWay,
  paidBeforeTheMonth,
  refundAcrossMonthBoundary,
  refundBesideSeriesCharge,
  refundChainPastTheMonthBefore,
  series,
  settlementLumpBesideAnotherCharge,
  successfulSyncStoreOf,
  type RecurringWorld,
} from "@/lib/budgets/__tests__/recurring-world";

let world: RecurringWorld;
/** Every evidence window anchor a read asked for, in order (#401). */
let evidenceAnchors: Date[] = [];

vi.mock("@/lib/budgets/outlook-drizzle-store", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/budgets/outlook-drizzle-store")>();
  return {
    ...original,
    drizzleSuccessfulSyncStore: {
      credentialBankTypes: () => successfulSyncStoreOf(world).credentialBankTypes(),
      lastRecordedSuccessPerBank: () => successfulSyncStoreOf(world).lastRecordedSuccessPerBank(),
      firstRecordedSuccessAt: () => successfulSyncStoreOf(world).firstRecordedSuccessAt(),
      syncRunningSince: () => successfulSyncStoreOf(world).syncRunningSince(),
    },
  };
});

vi.mock("@/lib/reconciliation/inbox-store", () => ({
  getPendingGroupCount: vi.fn(async () => 0),
}));

vi.mock("@/lib/analytics", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/analytics")>();
  return {
    ...original,
    getMonthTransactionDetails: vi.fn(async (year: number, month: number) =>
      monthRows(world, { year, month }),
    ),
    getTransactionDetailsBetween: vi.fn(async (from: string, to: string) =>
      world.rows.filter((r) => r.date >= from && r.date <= to),
    ),
    getRollupCategories: vi.fn(async () => []),
    getAccountBalances: vi.fn(async () => []),
  };
});

vi.mock("@/lib/recurring-detection", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/recurring-detection")>();
  return {
    ...original,
    drizzleRecurringStore: {
      getPersistedPatterns: vi.fn(async () => world.patterns),
      getTransactionsForDetection: vi.fn(async (asOf: Date) => {
        evidenceAnchors.push(asOf);
        return evidenceOf(world.rows).filter((r) => r.date >= original.evidenceSince(asOf));
      }),
    },
  };
});

vi.mock("@/lib/categories", () => ({
  getAssignableCategories: vi.fn(async () => []),
}));

vi.mock("@/lib/budgets", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/budgets")>();
  return {
    ...original,
    getBudgetStatuses: vi.fn(async () => []),
    getMonthlyTargets: vi.fn(async () => ({ expenseTarget: null, savingsTarget: null })),
  };
});

vi.mock("@/lib/transactions", () => ({
  getUncategorizedTransactionCount: vi.fn(async () => 0),
}));

vi.mock("@/lib/ai-categorization", () => ({
  createReviewStore: () => ({ getPendingSuggestionCount: async () => 0 }),
}));

import { getMonthOutlookWithStore, type MonthOutlookStore } from "@/lib/budgets";
import { evidenceSince, reversedAsOf } from "@/lib/recurring-detection";
import type { Insight } from "@/lib/analytics/insights";
import { GET as getAttention } from "../attention-counts/route";
import { GET as getInsights } from "../insights/route";
import { GET as getUpcoming } from "../recurring-upcoming/route";
import SubscriptionsPage from "@/app/(dashboard)/subscriptions/page";
import type { PaymentCandidate } from "@/lib/recurring-detection";
import type { AnomalyAlerts, SubscriptionRow } from "@/app/(dashboard)/subscriptions/rows";

type Charge = { id: string; late: boolean };
type Group = { charges: Charge[]; total: number };

const ids = (charges: readonly { id: string }[]) => charges.map((c) => c.id).sort();

const figure = (charges: readonly Charge[], total: number) => ({
  ids: ids(charges),
  count: charges.length,
  total,
  late: ids(charges.filter((c) => c.late)),
});

/** The month outlook over the world, through its real store seam; a target so it reaches `active`. */
function outlookStore(w: RecurringWorld): MonthOutlookStore {
  return {
    async loadMonth(month) {
      return monthRows(w, month);
    },
    async accountHistoryStarts() {
      return [{ credentialId: "cred-bank", earliest: "2024-01-01" }];
    },
    async expenseTarget() {
      return 20000;
    },
    async recurring(asOf) {
      evidenceAnchors.push(asOf);
      return {
        patterns: w.patterns,
        transactions: evidenceOf(w.rows).filter((r) => r.date >= evidenceSince(asOf)),
      };
    },
    async lastRunPerBank() {
      return [];
    },
    ...successfulSyncStoreOf(w),
  };
}

/** The surfaces outside the hero: the insight card, the upcoming groups and the attention count. */
async function sections(w: RecurringWorld) {
  world = w;
  vi.setSystemTime(w.now);
  const upcoming = (await (await getUpcoming()).json()) as { thisMonth: Group; later: Group };

  const query = `?year=${w.month.year}&month=${w.month.month}`;
  const { insights } = (await (
    await getInsights(new Request(`http://localhost:3000/api/insights${query}`))
  ).json()) as { insights: Insight[] };
  const card = insights.find((i) => i.kind === "upcoming-recurring");

  const { lateRecurring, anomalies } = (await (await getAttention()).json()) as {
    lateRecurring: number;
    anomalies: number;
  };
  return {
    insight: card ? figure(card.charges, card.total) : figure([], 0),
    thisMonth: figure(upcoming.thisMonth.charges, upcoming.thisMonth.total),
    later: ids(upcoming.later.charges),
    lateRecurring,
    anomalies,
  };
}

/** What the subscriptions page hands its view: the rows and the alerts it renders. */
async function subscriptionsPage(w: RecurringWorld) {
  world = w;
  vi.setSystemTime(w.now);
  const page = await SubscriptionsPage();
  const view = page.props.children[1] as {
    props: {
      subscriptions: SubscriptionRow[];
      alerts: AnomalyAlerts;
      candidates: Record<string, PaymentCandidate[]>;
    };
  };
  const { alerts, subscriptions, candidates } = view.props;
  return {
    candidates,
    rows: subscriptions,
    alertCount:
      alerts.priceChanges.length +
      alerts.missedPayments.length +
      alerts.dormant.length +
      alerts.newlyDetected.length,
    missed: alerts.missedPayments.map((a) => a.patternId),
    dormant: alerts.dormant.map((a) => a.patternId),
  };
}

async function surfaces(w: RecurringWorld) {
  world = w;
  vi.setSystemTime(w.now);
  const outlook = await getMonthOutlookWithStore(
    w.month,
    { today: w.today, now: w.now },
    outlookStore(w),
  );
  if (outlook.state !== "active") throw new Error(`expected active, got ${outlook.state}`);
  return {
    outlook: figure(outlook.dueCharges, outlook.dueRecurring),
    ...(await sections(w)),
  };
}

describe("recurring still due this month, across the home surfaces", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each(Object.entries({ ...WORLDS, ...SYNC_DAY_WORLDS }))(
    "%s: the hero's קבועים, the insight card and עוד החודש show the same charges, subtotal and late ones",
    async (_, w) => {
      const { outlook, insight, thisMonth, lateRecurring } = await surfaces(w);
      expect(insight).toEqual(outlook);
      expect(thisMonth).toEqual(outlook);
      expect(lateRecurring).toBe(outlook.late.length);
    },
  );

  describe("late only once the data covers the due date (#400)", () => {
    const all = ["Gym", "Phone", "Rent", "Stream"].map((name) => `series-Invented ${name}`);

    it("on Dec 5 after a sync on Nov 28: all four still due at the same subtotal, none late", async () => {
      const synced = await surfaces(decemberSynced);
      const unsynced = await surfaces(decemberUnsynced);
      for (const figure of [unsynced.outlook, unsynced.insight, unsynced.thisMonth]) {
        expect(figure).toEqual({ ids: all, count: 4, total: 3310, late: [] });
      }
      expect(unsynced.lateRecurring).toBe(0);
      expect(synced.outlook).toEqual({ ids: all, count: 4, total: 3310, late: all });
      expect(synced.lateRecurring).toBe(4);
    });

    it("lets the oldest sync govern when one bank synced today and another in November", async () => {
      const { outlook, lateRecurring } = await surfaces(decemberOneBankBehind);
      expect(outlook).toMatchObject({ count: 4, late: [] });
      expect(lateRecurring).toBe(0);
    });

    it("counts a sync at 00:30 in Israel as that day: on Dec 8, Dec 5 is late, Dec 6 and 7 are not", async () => {
      const { outlook, lateRecurring } = await surfaces(decemberSyncedAfterMidnight);
      expect(outlook).toMatchObject({ count: 3, late: ["series-Invented Water"] });
      expect(lateRecurring).toBe(1);
    });

    it("marks nothing late with no successful sync", async () => {
      const { insight, thisMonth, lateRecurring } = await sections(decemberNeverSynced);
      expect(thisMonth).toEqual({ ids: all, count: 4, total: 3310, late: [] });
      expect(insight).toEqual(thisMonth);
      expect(lateRecurring).toBe(0);
    });
  });

  describe("a charge paid another way (#444)", () => {
    const club = "series-Invented Club";
    const nothing = { ids: [], count: 0, total: 0, late: [] };

    it("is due, late and missed on every surface until it is linked, then on none", async () => {
      const rows = paidAnotherWay.rows.map((r) => ({ ...r, paysSeriesId: undefined }));
      const unlinked = { ...paidAnotherWay, rows };
      const before = await surfaces(unlinked);
      expect(before.outlook).toEqual({ ids: [club], count: 1, total: 700, late: [club] });
      expect(before).toMatchObject({ lateRecurring: 1, anomalies: 1 });
      expect(await subscriptionsPage(unlinked)).toMatchObject({
        missed: [club],
        candidates: { [club]: [{ description: "Invented Transfer", amount: 700 }] },
      });

      const after = await surfaces(paidAnotherWay);
      for (const figure of [after.outlook, after.insight, after.thisMonth]) {
        expect(figure).toEqual(nothing);
      }
      expect(after).toMatchObject({ later: [club], lateRecurring: 0, anomalies: 0 });
      expect(await subscriptionsPage(paidAnotherWay)).toMatchObject({
        alertCount: 0,
        candidates: {},
        rows: [{ paidAnotherWay: [{ description: "Invented Transfer", amount: 700 }] }],
      });
    });

    it("expects next month's charge on its usual day, not a month after the payment (#446)", async () => {
      const { outlook, anomalies } = await surfaces(monthAfterPaidAnotherWay);
      expect(outlook).toEqual({ ids: [club], count: 1, total: 700, late: [] });
      expect(anomalies).toBe(0);

      const on = (today: string) => ({
        ...monthAfterPaidAnotherWay,
        today,
        now: new Date(`${today}T09:00:00Z`),
      });
      expect((await surfaces(on("2026-07-10"))).outlook.late).toEqual([]);
      expect((await surfaces(on("2026-07-11"))).outlook.late).toEqual([club]);
    });

    it("reads a charge paid before its month as arrived in it, on every surface (#446)", async () => {
      const { outlook, insight, thisMonth, later, anomalies } = await surfaces(paidBeforeTheMonth);
      for (const figure of [outlook, insight, thisMonth]) expect(figure).toEqual(nothing);
      expect(later).toEqual([club]);
      expect(anomalies).toBe(0);
    });

    it("still expects this month's charge when the last one was paid in it (#446)", async () => {
      const { outlook, insight, thisMonth } = await surfaces(paidAfterTheMonth);
      for (const figure of [outlook, insight, thisMonth]) {
        expect(figure).toEqual({ ids: [club], count: 1, total: 700, late: [] });
      }
    });

    it("doesn't date the next charge on the one just paid ahead (#446)", async () => {
      const onLastOfMay = {
        ...paidBeforeTheMonth,
        month: { year: 2026, month: 5 },
        today: "2026-05-31",
        now: new Date("2026-05-31T09:00:00Z"),
      };
      const { outlook, later } = await surfaces(onLastOfMay);
      expect(outlook).toEqual(nothing);
      expect(later).toEqual([club]);
      const [row] = (await subscriptionsPage(onLastOfMay)).rows;
      expect(row.liveness).toEqual({
        kind: "upcoming",
        projectedDate: "2026-07-01",
        lastChargeDate: "2026-05-31",
        daysUntil: 31,
      });
    });
  });

  describe("silence measured up to the data (#401)", () => {
    const club = "series-Invented Club";

    it("on Oct 2 with the oldest sync on Aug 22: still due, not late, no anomaly, and the row says it isn't synced", async () => {
      const { outlook, insight, thisMonth, lateRecurring, anomalies } =
        await surfaces(octoberStaleSinceAugust);
      for (const figure of [outlook, insight, thisMonth]) {
        expect(figure).toEqual({ ids: [club], count: 1, total: 90, late: [] });
      }
      expect(lateRecurring).toBe(0);
      expect(anomalies).toBe(0);

      const page = await subscriptionsPage(octoberStaleSinceAugust);
      expect(page).toMatchObject({ alertCount: 0, missed: [], dormant: [] });
      expect(page.rows[0].liveness).toEqual({
        kind: "unsynced",
        projectedDate: "2026-09-16",
        syncDay: "2026-08-22",
      });
    });

    it("after a sync on Sep 28 the data covers the cadence and the grace: late, and a missed payment", async () => {
      const { outlook, lateRecurring, anomalies } = await surfaces(octoberSyncedWithoutSeptember);
      expect(outlook).toEqual({ ids: [club], count: 1, total: 90, late: [club] });
      expect(lateRecurring).toBe(1);
      expect(anomalies).toBe(1);
      expect(await subscriptionsPage(octoberSyncedWithoutSeptember)).toMatchObject({
        alertCount: 1,
        missed: [club],
        dormant: [],
      });
    });

    it("lets the oldest sync govern when one bank synced today and another on Aug 22", async () => {
      const { outlook, anomalies } = await surfaces(octoberOneBankSinceAugust);
      expect(outlook).toMatchObject({ ids: [club], late: [] });
      expect(anomalies).toBe(0);
    });

    it("raises no missed payment and no dormant series with no successful sync", async () => {
      // 46 days silent on Oct 2, and a pool with no charge at all: both dormant
      // once anything has synced.
      const neverSynced: RecurringWorld = {
        ...octoberStaleSinceAugust,
        syncs: [],
        patterns: [
          ...octoberStaleSinceAugust.patterns,
          series("Invented Pool", "monthly", { expectedAmount: 50 }),
        ],
      };
      expect((await sections(neverSynced)).anomalies).toBe(0);
      expect(await subscriptionsPage(neverSynced)).toMatchObject({ missed: [], dormant: [] });

      const synced = {
        ...neverSynced,
        syncs: [{ bank: "discount", finishedAt: neverSynced.now }],
      };
      expect(await subscriptionsPage(synced)).toMatchObject({
        dormant: [club, "series-Invented Pool"],
      });
    });

    describe("the evidence window ends where silence ends", () => {
      /** What every surface says of the world's one series. */
      async function verdict(w: RecurringWorld) {
        const { outlook, insight, thisMonth, lateRecurring, anomalies } = await surfaces(w);
        const page = await subscriptionsPage(w);
        return {
          due: outlook.ids,
          late: outlook.late,
          insight: insight.ids,
          thisMonth: thisMonth.ids,
          lateRecurring,
          anomalies,
          missed: page.missed,
          dormant: page.dormant,
          row: page.rows[0].liveness.kind,
        };
      }

      it("keeps an annual series missed, due and late two weeks after a stale sync, not a series with no evidence", async () => {
        const insurance = "series-Invented Insurance";
        const onSyncDay: RecurringWorld = {
          month: { year: 2026, month: 11 },
          today: "2026-11-30",
          now: new Date("2026-11-30T09:00:00Z"),
          patterns: [series("Invented Insurance", "annual", { expectedAmount: 600 })],
          rows: [
            debit("Invented Insurance", "2024-06-01", 600),
            debit("Invented Insurance", "2025-06-01", 600),
          ],
        };
        const twoWeeksOn: RecurringWorld = {
          ...onSyncDay,
          month: { year: 2026, month: 12 },
          today: "2026-12-14",
          now: new Date("2026-12-14T09:00:00Z"),
          syncs: [{ bank: "discount", finishedAt: onSyncDay.now }],
        };
        const synced = await verdict(onSyncDay);
        expect(synced).toEqual({
          due: [insurance],
          late: [insurance],
          insight: [insurance],
          thisMonth: [insurance],
          lateRecurring: 1,
          anomalies: 1,
          missed: [insurance],
          dormant: [],
          row: "passed",
        });
        expect(await verdict(twoWeeksOn)).toEqual(synced);
      });

      it("keeps a series last charged long before a stale sync live months later, with no alert", async () => {
        const onSyncDay: RecurringWorld = {
          month: { year: 2026, month: 1 },
          today: "2026-01-09",
          now: new Date("2026-01-09T09:00:00Z"),
          patterns: [series("Invented Licence", "annual", { expectedAmount: 400 })],
          rows: [debit("Invented Licence", "2025-03-09", 400)],
        };
        const monthsOn: RecurringWorld = {
          ...onSyncDay,
          month: { year: 2026, month: 9 },
          today: "2026-09-16",
          now: new Date("2026-09-16T09:00:00Z"),
          syncs: [{ bank: "discount", finishedAt: onSyncDay.now }],
        };
        const alerts = ({ anomalies, missed, dormant }: Awaited<ReturnType<typeof verdict>>) => ({
          anomalies,
          missed,
          dormant,
        });
        const synced = await verdict(onSyncDay);
        const later = await verdict(monthsOn);
        expect(alerts(synced)).toEqual({ anomalies: 0, missed: [], dormant: [] });
        expect(alerts(later)).toEqual(alerts(synced));
        expect(synced.row).toBe("upcoming");
        expect(later).toMatchObject({
          row: "unsynced",
          due: ["series-Invented Licence"],
          insight: ["series-Invented Licence"],
          late: [],
        });
      });

      it("reads every surface's evidence from now when synced today, as before", async () => {
        evidenceAnchors = [];
        await surfaces(decemberSynced);
        await subscriptionsPage(decemberSynced);
        expect(evidenceAnchors.length).toBeGreaterThan(0);
        expect(evidenceAnchors.map((d) => d.getTime())).toEqual(
          evidenceAnchors.map(() => decemberSynced.now.getTime()),
        );
      });

      it("anchors every surface's evidence at the oldest sync's day when it is stale", async () => {
        evidenceAnchors = [];
        await surfaces(octoberStaleSinceAugust);
        await subscriptionsPage(octoberStaleSinceAugust);
        expect(evidenceAnchors.length).toBeGreaterThan(0);
        expect(new Set(evidenceAnchors.map((d) => d.toISOString()))).toEqual(
          new Set(["2026-08-22T00:00:00.000Z"]),
        );
      });
    });

    it.each(Object.entries({ ...WORLDS, ...SYNC_DAY_WORLDS, decemberNeverSynced }))(
      "%s: the subscriptions page's alerts are the attention count",
      async (_, w) => {
        const { anomalies } = await sections(w);
        expect((await subscriptionsPage(w)).alertCount).toBe(anomalies);
      },
    );
  });

  describe("a refund takes back its own merchant's purchase on every surface (#412)", () => {
    async function insightCard(w: RecurringWorld, kind: Insight["kind"]) {
      world = w;
      vi.setSystemTime(w.now);
      const query = `?year=${w.month.year}&month=${w.month.month}`;
      const { insights } = (await (
        await getInsights(new Request(`http://localhost:3000/api/insights${query}`))
      ).json()) as { insights: Insight[] };
      return insights.find((i) => i.kind === kind);
    }

    const biggestExpenseCard = (w: RecurringWorld) => insightCard(w, "biggest-expense");

    /** `w`'s month's recap, as the month after shows it on `day`. */
    const recapCard = (w: RecurringWorld, day: string) => {
      const [year, month] = day.split("-").map(Number);
      const now = new Date(`${day}T09:00:00Z`);
      return insightCard({ ...w, month: { year, month }, today: day, now }, "recap");
    };

    it.each([
      ["beside the series' charge", refundBesideSeriesCharge, "Invented Stream@2026-06-06"],
      ["across the month boundary", refundAcrossMonthBoundary, "Invented Stream@2026-12-02"],
    ])(
      "%s: detection, the due rule, the outlook and the insights read all hold the series' charge as happened",
      async (_, w, chargeId) => {
        expect(reversedAsOf(evidenceOf(w.rows), w.today).has(chargeId)).toBe(false);

        const { outlook, insight, thisMonth, later } = await surfaces(w);
        for (const figure of [outlook, insight, thisMonth]) {
          expect(figure).toEqual({ ids: [], count: 0, total: 0, late: [] });
        }
        expect(later).toEqual(["series-Invented Stream"]);
        expect(await subscriptionsPage(w)).toMatchObject({ missed: [], dormant: [] });

        expect(await biggestExpenseCard(w)).toMatchObject({ transactionId: chargeId });
      },
    );

    it("leaves a flagged settlement lump out of the pairing on every month surface, while detection's own reading pairs it", async () => {
      const w = settlementLumpBesideAnotherCharge;
      const chargeId = "Invented Stream@2026-03-04";
      expect(reversedAsOf(evidenceOf(w.rows), w.today).has(chargeId)).toBe(false);
      expect(await subscriptionsPage(w)).toMatchObject({ missed: [], dormant: [] });

      const { outlook, insight, thisMonth } = await surfaces(w);
      expect(outlook.ids).toEqual(["series-Invented Stream"]);
      expect(insight).toEqual(outlook);
      expect(thisMonth).toEqual(outlook);

      expect(await biggestExpenseCard(w)).toMatchObject({
        transactionId: "Invented Bakery@2026-03-06",
      });
      expect(await recapCard(w, "2026-04-06")).toMatchObject({
        mostExpensiveDay: { date: "2026-03-06", amount: 25 },
      });
    });

    it("holds the series' charge as happened on every surface when a chain of refunds reaches back past the month before", async () => {
      const w = refundChainPastTheMonthBefore;
      const chargeId = "Invented Stream@2026-04-04";
      expect(reversedAsOf(evidenceOf(w.rows), w.today).has(chargeId)).toBe(false);

      const { outlook, insight, thisMonth, later } = await surfaces(w);
      for (const figure of [outlook, insight, thisMonth]) {
        expect(figure).toEqual({ ids: [], count: 0, total: 0, late: [] });
      }
      expect(later).toEqual(["series-Invented Stream"]);
      expect(await subscriptionsPage(w)).toMatchObject({ missed: [], dormant: [] });

      expect(await biggestExpenseCard(w)).toMatchObject({ transactionId: chargeId });
      expect(await recapCard(w, "2026-05-06")).toMatchObject({
        mostExpensiveDay: { date: "2026-04-04", amount: 40 },
      });
    });
  });

  describe("a charge the bank lists ahead is the next payment on every surface (#416)", () => {
    /** Each series' date on home's upcoming list, and its next payment on the subscriptions page. */
    async function dates(w: RecurringWorld) {
      world = w;
      vi.setSystemTime(w.now);
      const upcoming = (await (await getUpcoming()).json()) as {
        thisMonth: { charges: { id: string; date: string }[] };
        later: { charges: { id: string; date: string }[] };
      };
      const { rows } = await subscriptionsPage(w);
      return {
        home: [...upcoming.thisMonth.charges, ...upcoming.later.charges].map((c) => [c.id, c.date]),
        page: rows.map((r) => [r.id, r.projectedDate]),
      };
    }

    it("on 14 December: due on 22 December at home, the next payment on 22 December on the page, listed once", async () => {
      const { home, page } = await dates(listedAheadOnDecember14);
      expect(home).toEqual([["series-Invented Gym", "2026-12-22"]]);
      expect(page).toEqual(home);
    });

    it("on 14 December the recap counts the series among the live ones, on its listed day inside the horizon", async () => {
      world = listedAheadOnDecember14;
      vi.setSystemTime(world.now);
      const { insights } = (await (
        await getInsights(new Request("http://localhost:3000/api/insights?year=2026&month=12"))
      ).json()) as { insights: Insight[] };
      expect(insights.find((i) => i.kind === "recap")).toMatchObject({
        recurring: { count: 1, monthlyTotal: 64 },
      });
    });

    it("with next month's charge listed too, both surfaces name this month's", async () => {
      const { home, page } = await dates(WORLDS.listedAhead);
      expect(home).toEqual([["series-Invented Gym", "2026-06-20"]]);
      expect(page).toEqual(home);
    });

    it("dates a charge listed after the month's end on its own day under בהמשך, as the page does", async () => {
      const { home, page } = await dates(listedAfterMonthEnd);
      expect(home).toEqual([["series-Invented Gym", "2027-01-06"]]);
      expect(page).toEqual(home);
    });
  });

  it("lists an arrived charge's next cycle only under בהמשך, in no this-month figure", async () => {
    const { outlook, insight, thisMonth, later } = await surfaces(WORLDS.nextCycle);
    const arrived = "series-Invented Stream";
    expect(later).toEqual([arrived]);
    for (const figure of [outlook, insight, thisMonth]) {
      expect(figure).toMatchObject({ ids: ["series-Invented Phone"], count: 1, total: 90 });
    }
  });

  it("judges the upcoming month and silence on the Israel day, not the UTC one", async () => {
    // Last charged Apr 17: 44 days of silence on May 31, 45 (dead) on June 1.
    world = {
      month: { year: 2026, month: 6 },
      today: "2026-06-01",
      now: new Date("2026-06-01T09:00:00Z"),
      syncs: [{ bank: "discount", finishedAt: new Date("2026-05-31T19:00:00Z") }],
      patterns: [series("Invented Stream")],
      rows: [
        debit("Invented Stream", "2026-03-17", 40),
        debit("Invented Stream", "2026-04-17", 40),
      ],
    };
    // 23:00 on May 31 in Israel: May, and the series is late but live.
    vi.setSystemTime(new Date("2026-05-31T20:00:00Z"));
    const may = await (await getUpcoming()).json();
    expect(may.today).toBe("2026-05-31");
    expect(may.thisMonth.charges).toMatchObject([
      { id: "series-Invented Stream", date: "2026-05-17", late: true },
    ]);
    // 01:30 on June 1 in Israel, still May 31 in UTC, after a sync at 00:30:
    // June, and the series is dead.
    world = {
      ...world,
      syncs: [{ bank: "discount", finishedAt: new Date("2026-05-31T21:30:00Z") }],
    };
    vi.setSystemTime(new Date("2026-05-31T22:30:00Z"));
    const june = await (await getUpcoming()).json();
    expect(june).toEqual({
      today: "2026-06-01",
      thisMonth: { charges: [], total: 0 },
      later: { charges: [], total: 0 },
    });
  });

  it("keeps a series live while its silence reaches the death threshold only in days nobody has read (#401)", async () => {
    // Last charged Apr 17, synced on May 31 (44 days), seen on June 1 (45): still
    // due on May 17, late since the data covers that day.
    world = {
      month: { year: 2026, month: 6 },
      today: "2026-06-01",
      now: new Date("2026-06-01T09:00:00Z"),
      syncs: [{ bank: "discount", finishedAt: new Date("2026-05-31T19:00:00Z") }],
      patterns: [series("Invented Stream")],
      rows: [
        debit("Invented Stream", "2026-03-17", 40),
        debit("Invented Stream", "2026-04-17", 40),
      ],
    };
    vi.setSystemTime(world.now);
    const june = await (await getUpcoming()).json();
    expect(june.thisMonth.charges).toMatchObject([
      { id: "series-Invented Stream", date: "2026-05-17", late: true },
    ]);
  });
});
