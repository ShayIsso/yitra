import { describe, it, expect } from "vitest";
import { getMonthOutlookWithStore, type MonthOutlookStore, type OutlookRow } from "@/lib/budgets";
import { extractMerchant } from "@/lib/transaction-matching";
import type { DetectionTransaction, PersistedRecurringPattern } from "@/lib/recurring-detection";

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

/** Money-out evidence, as the recurring store reads it: debits only. */
const evidenceOf = (rows: OutlookRow[]): DetectionTransaction[] =>
  rows
    .filter((r) => r.chargedAmount < 0)
    .map((r) => ({
      id: r.id,
      description: r.description,
      date: r.date,
      chargedAmount: r.chargedAmount,
    }));

function store(rows: OutlookRow[]): MonthOutlookStore {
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
      return [{ bank: "discount", finishedAt: SYNCED }];
    },
    async firstRecordedSuccessAt() {
      return SYNCED;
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

  it("keeps a series due when only a small same-merchant row stands beside its reversed charge (#381)", async () => {
    const outlook = await getMonthOutlookWithStore(
      JUNE,
      { today: "2026-06-13", now: SYNCED },
      store([
        ...priorRent,
        groceries,
        row("rent-small-9", "2026-06-09", -50, "rent"),
        rentDebit,
        rentReversal,
      ]),
    );
    expect(outlook).toMatchObject({
      state: "active",
      spent: 650,
      dueRecurring: 4000,
      remaining: 15350,
      dueCharges: [{ id: "series-rent", expectedDate: "2026-06-10", late: true }],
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
