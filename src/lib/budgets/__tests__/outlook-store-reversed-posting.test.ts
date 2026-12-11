import { describe, it, expect } from "vitest";
import { syncDayOf } from "@/lib/calendar";
import { getMonthOutlookWithStore, type MonthOutlookStore, type OutlookRow } from "@/lib/budgets";
import { extractMerchant } from "@/lib/transaction-matching";
import { assessSeries, type PersistedRecurringPattern } from "@/lib/recurring-detection";
import { evidenceOf } from "./recurring-world";

/** All figures and names invented. */
const SYNCED = new Date("2026-06-13T06:00:00Z");
const JUNE = { year: 2026, month: 6 };
const RENT = "דירה לדוגמה";

const rentSeries: PersistedRecurringPattern = {
  id: "series-rent",
  merchant: extractMerchant(RENT),
  expectedAmount: 4000,
  cadence: "monthly",
  occurrenceDates: [],
  lastMatchedTxnId: "unused",
  patternFingerprint: "fp-rent",
  nextExpectedDate: new Date("2026-06-10"),
  displayName: null,
  status: "active",
  confirmedAt: new Date("2026-03-01"),
};

function row(id: string, date: string, chargedAmount: number, categoryId: string): OutlookRow {
  return {
    id,
    date,
    description: categoryId === "rent" ? RENT : "סופר לדוגמה",
    chargedAmount,
    categoryId,
    categoryType: "expense",
    reconciliationRole: null,
  };
}

function store(rows: OutlookRow[], syncedAt = SYNCED): MonthOutlookStore {
  return {
    async loadMonth({ year, month }) {
      const key = `${year}-${String(month).padStart(2, "0")}-`;
      return rows.filter((r) => r.date.startsWith(key));
    },
    async accountHistoryStarts() {
      return [{ credentialId: "cred-bank", earliest: "2025-01-01" }];
    },
    async expenseTarget() {
      return 20000;
    },
    async recurring() {
      return { patterns: [rentSeries], transactions: evidenceOf(rows) };
    },
    async credentialBankTypes() {
      return ["discount"];
    },
    async lastRunPerBank() {
      return [];
    },
    async lastRecordedSuccessPerBank() {
      return [{ bank: "discount", finishedAt: syncedAt }];
    },
    async firstRecordedSuccessAt() {
      return syncedAt;
    },
    async syncRunningSince() {
      return null;
    },
  };
}

const priorRent = [
  row("rent-04", "2026-04-10", -4000, "rent"),
  row("rent-05", "2026-05-10", -4000, "rent"),
];
const groceries = row("groceries-3", "2026-06-03", -600, "groceries");
const rentDebit = row("rent-10", "2026-06-10", -4000, "rent");
const rentReversal = row("rent-reversal-11", "2026-06-11", 4000, "rent");

describe("getMonthOutlookWithStore — reversed postings", () => {
  it("keeps a series due and late while its only posting this month is reversed", async () => {
    const outlook = await getMonthOutlookWithStore(
      JUNE,
      { today: "2026-06-13", now: SYNCED },
      store([...priorRent, groceries, rentDebit, rentReversal]),
    );
    expect(outlook).toMatchObject({
      state: "active",
      spent: 600,
      dueRecurring: 4000,
      remaining: 15400,
      dueCharges: [{ id: "series-rent", expectedDate: "2026-06-10", arrived: false, late: true }],
    });
  });

  it("arrives through the real posting after the reversal", async () => {
    const outlook = await getMonthOutlookWithStore(
      JUNE,
      { today: "2026-06-16", now: SYNCED },
      store([
        ...priorRent,
        groceries,
        rentDebit,
        rentReversal,
        row("rent-15", "2026-06-15", -4000, "rent"),
      ]),
    );
    expect(outlook).toMatchObject({ spent: 4600, dueRecurring: 0, dueCharges: [] });
  });

  it("arrives through the earlier of two postings when the later one is reversed", async () => {
    const outlook = await getMonthOutlookWithStore(
      JUNE,
      { today: "2026-06-13", now: SYNCED },
      store([
        ...priorRent,
        groceries,
        row("rent-8", "2026-06-08", -4000, "rent"),
        rentDebit,
        rentReversal,
      ]),
    );
    expect(outlook).toMatchObject({ spent: 4600, dueRecurring: 0, dueCharges: [] });
  });
});

describe("getMonthOutlookWithStore — which postings are the series' charge (#381)", () => {
  const clock = { today: "2026-06-17", now: new Date("2026-06-17T09:00:00Z") };
  const food = row("groceries-4", "2026-06-04", -600, "groceries");

  it("keeps a series due when only a small same-merchant row stands beside its reversed charge", async () => {
    const outlook = await getMonthOutlookWithStore(
      JUNE,
      clock,
      store(
        [
          row("rent-04-06", "2026-04-06", -4000, "rent"),
          row("rent-05-06", "2026-05-06", -4000, "rent"),
          food,
          row("rent-06-06", "2026-06-06", -4000, "rent"),
          row("rent-reversal-8", "2026-06-08", 4000, "rent"),
          row("rent-small-9", "2026-06-09", -50, "rent"),
        ],
        clock.now,
      ),
    );
    expect(outlook).toMatchObject({
      state: "active",
      spent: 650,
      dueRecurring: 4000,
      remaining: 15350,
      dueCharges: [{ id: "series-rent", expectedDate: "2026-06-06", late: true }],
    });
  });

  it("ends the month where a charge posted once would when it was reversed after a stale data day and posted again", async () => {
    const synced = new Date("2026-06-06T06:00:00Z");
    const prior = [
      row("rent-04-05", "2026-04-05", -4000, "rent"),
      row("rent-05-05", "2026-05-05", -4000, "rent"),
    ];
    const posted = row("rent-5", "2026-06-05", -4000, "rent");
    const once = await getMonthOutlookWithStore(
      JUNE,
      clock,
      store([...prior, food, posted], synced),
    );
    const corrected = await getMonthOutlookWithStore(
      JUNE,
      clock,
      store(
        [
          ...prior,
          food,
          posted,
          row("rent-reversal-8", "2026-06-08", 4000, "rent"),
          row("rent-9", "2026-06-09", -4000, "rent"),
        ],
        synced,
      ),
    );
    if (once.state !== "active" || corrected.state !== "active") throw new Error("not active");
    expect(corrected.projection?.total).toBe(once.projection?.total);
    expect(corrected.dueCharges).toEqual([]);
  });

  it("reads a reversed charge as one that never posted, from the reversal through dormancy to the month's end", async () => {
    const prior = [
      row("rent-04-06", "2026-04-06", -4000, "rent"),
      row("rent-05-06", "2026-05-06", -4000, "rent"),
      food,
    ];
    const reversedPair = [
      row("rent-06-06", "2026-06-06", -4000, "rent"),
      row("rent-reversal-8", "2026-06-08", 4000, "rent"),
    ];
    const onDay = async (rows: OutlookRow[], day: number) => {
      const today = `2026-06-${String(day).padStart(2, "0")}`;
      const now = new Date(`${today}T09:00:00Z`);
      const seen = rows.filter((r) => r.date <= today);
      const outlook = await getMonthOutlookWithStore(JUNE, { today, now }, store(seen, now));
      if (outlook.state !== "active") throw new Error("not active");
      const { projections, alerts } = assessSeries(
        [rentSeries],
        evidenceOf(seen),
        now,
        syncDayOf(now),
      );
      return {
        live: projections[0].isLive,
        due: outlook.dueCharges.map((c) => c.id),
        remaining: outlook.remaining,
        missed: alerts.missedPayments.map((a) => a.daysOverdue),
        dormant: alerts.dormant.length,
      };
    };

    const days = Array.from({ length: 23 }, (_, i) => 8 + i);
    const reversed = await Promise.all(days.map((d) => onDay([...prior, ...reversedPair], d)));
    const neverPosted = await Promise.all(days.map((d) => onDay(prior, d)));
    expect(reversed).toEqual(neverPosted);
    expect(reversed[0]).toMatchObject({ live: true, due: ["series-rent"] });
    expect(reversed.at(-1)).toMatchObject({ live: false, due: [], dormant: 1 });
  });

  it("reads a dormant series' reversed pair on a stale data day as any other merchant's refunded purchase", async () => {
    const synced = new Date("2026-06-06T06:00:00Z");
    const dormantClock = { today: "2026-06-24", now: new Date("2026-06-24T09:00:00Z") };
    const pair = [
      row("rent-5", "2026-06-05", -4000, "rent"),
      row("rent-reversal-8", "2026-06-08", 4000, "rent"),
    ];
    const outlookWith = async (pairRows: OutlookRow[]) => {
      const outlook = await getMonthOutlookWithStore(
        JUNE,
        dormantClock,
        store(
          [
            // Silent since Apr 5 as of the Jun 6 sync: dormant on the data itself (#401).
            row("rent-03-05", "2026-03-05", -4000, "rent"),
            row("rent-04-05", "2026-04-05", -4000, "rent"),
            food,
            ...pairRows,
          ],
          synced,
        ),
      );
      if (outlook.state !== "active") throw new Error("not active");
      return outlook;
    };

    const asRent = await outlookWith(pair);
    const asOther = await outlookWith(pair.map((r) => ({ ...r, description: "מאפייה לדוגמה" })));
    expect(asRent.dueCharges).toEqual([]);
    expect(asRent.projection).not.toBeNull();
    expect(asRent.projection?.total).toBe(asOther.projection?.total);
    expect(asRent.remaining).toBe(asOther.remaining);
  });
});
