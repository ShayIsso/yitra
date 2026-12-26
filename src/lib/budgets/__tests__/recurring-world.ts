/**
 * Invented recurring-charge worlds for the "due this month" rule (#353): each
 * is one home screen's data — the series, every stored row, the month and the
 * Israel calendar day — so the rule's own suite and the cross-surface agreement
 * suite read the same fixtures. All names and figures are invented.
 */
import type { RecurringDueInput, SuccessfulSyncStore } from "@/lib/budgets";
import type { MonthOutlookInput, OutlookRow, YearMonth } from "@/lib/budgets";
import { syncDayOf, type SyncDay } from "@/lib/calendar";
import type {
  Cadence,
  DetectionTransaction,
  PersistedRecurringPattern,
} from "@/lib/recurring-detection";
import { extractMerchant } from "@/lib/transaction-matching";

/** A stored row, with the series the user linked it to and the due day that settles, if any (#444, #446). */
export type WorldRow = OutlookRow & { paysSeriesId?: string; settlesOn?: string };

export type RecurringWorld = {
  month: YearMonth;
  /** YYYY-MM-DD, the home calendar day. */
  today: string;
  /** An instant on `today` in Israel. */
  now: Date;
  patterns: PersistedRecurringPattern[];
  /** Every stored row, any month. */
  rows: WorldRow[];
  /**
   * Each connected institution's latest successful sync. Absent: one bank,
   * synced at `now`. Empty: one bank connected that has never succeeded.
   */
  syncs?: { bank: string; finishedAt: Date }[];
};

const syncsOf = (world: RecurringWorld) =>
  world.syncs ?? [{ bank: "discount", finishedAt: world.now }];

/** The earliest sync in the world; with one sync per bank, also the first ever. */
function earliestSync(world: RecurringWorld): Date | null {
  const times = syncsOf(world).map((s) => s.finishedAt.getTime());
  return times.length === 0 ? null : new Date(Math.min(...times));
}

/** The world's syncs as the shared successful-sync read takes them. */
export function successfulSyncStoreOf(world: RecurringWorld): SuccessfulSyncStore {
  const syncs = syncsOf(world);
  return {
    async credentialBankTypes() {
      return syncs.length === 0 ? ["discount"] : syncs.map((s) => s.bank);
    },
    async lastRecordedSuccessPerBank() {
      return syncs;
    },
    async firstRecordedSuccessAt() {
      return earliestSync(world);
    },
    async syncRunningSince() {
      return null;
    },
  };
}

export function series(
  description: string,
  cadence: Cadence = "monthly",
  over: Partial<PersistedRecurringPattern> = {},
): PersistedRecurringPattern {
  return {
    id: `series-${description}`,
    merchant: extractMerchant(description),
    expectedAmount: 0,
    cadence,
    occurrenceDates: [],
    lastMatchedTxnId: "unused",
    patternFingerprint: `fp-${description}`,
    nextExpectedDate: new Date("2026-01-01"),
    displayName: null,
    status: "active",
    confirmedAt: new Date("2026-01-01"),
    ...over,
  };
}

/** A stored debit, categorized as an expense unless told otherwise. */
export function debit(
  description: string,
  date: string,
  amount: number,
  over: Partial<WorldRow> = {},
): WorldRow {
  return {
    id: `${description}@${date}`,
    date,
    description,
    chargedAmount: -amount,
    categoryId: `cat-${description}`,
    categoryType: "expense",
    reconciliationRole: null,
    ...over,
  };
}

/** A month outlook's input, its recurring evidence read off its rows unless it brings its own. */
export function outlookInput(
  input: Omit<MonthOutlookInput, "reversalEvidence"> &
    Partial<Pick<MonthOutlookInput, "reversalEvidence">>,
): MonthOutlookInput {
  return { ...input, reversalEvidence: input.reversalEvidence ?? evidenceOf(input.rows) };
}

/**
 * The evidence as the recurring store reads it (`readDetectionEvidence`): debits
 * that aren't internal flows, uncategorized kept, and expense-typed credits.
 */
export function evidenceOf(rows: readonly WorldRow[]): DetectionTransaction[] {
  const internal = ["transfer", "ignore", "investment"];
  return rows
    .filter((r) =>
      r.chargedAmount < 0
        ? !internal.includes(r.categoryType ?? "")
        : r.chargedAmount > 0 && r.categoryType === "expense",
    )
    .map((r) => ({
      id: r.id,
      description: r.description,
      date: r.date,
      chargedAmount: r.chargedAmount,
      categoryId: r.categoryId,
      categoryType: r.categoryType,
      reconciliationRole: r.reconciliationRole ?? undefined,
      paysSeriesId: r.paysSeriesId,
      settlesOn: r.settlesOn,
    }));
}

const monthPrefix = ({ year, month }: YearMonth) => `${year}-${String(month).padStart(2, "0")}-`;

export function monthRows(world: RecurringWorld, month: YearMonth = world.month): OutlookRow[] {
  return world.rows.filter((r) => r.date.startsWith(monthPrefix(month)));
}

/** The world's oldest sync as the shared read would give its day. */
export function syncDayOfWorld(world: RecurringWorld): SyncDay | null {
  return syncDayOf(earliestSync(world));
}

/** The rule's input for the world. */
export function inputOf(world: RecurringWorld): RecurringDueInput {
  return {
    month: world.month,
    today: world.today,
    syncDay: syncDayOfWorld(world),
    patterns: world.patterns,
    transactions: evidenceOf(world.rows),
    rows: monthRows(world),
  };
}

const JUNE = { year: 2026, month: 6 };
const june = (today: string, patterns: PersistedRecurringPattern[], rows: WorldRow[]) => ({
  month: JUNE,
  today,
  now: new Date(`${today}T09:00:00Z`),
  patterns,
  rows,
});

/** Case 1: the bank already lists this month's charge for a later day, and next month's too. */
export const listedAhead: RecurringWorld = june(
  "2026-06-12",
  [series("Invented Gym")],
  [
    debit("Invented Gym", "2026-04-20", 150),
    debit("Invented Gym", "2026-05-20", 150),
    debit("Invented Gym", "2026-06-20", 150),
    debit("Invented Gym", "2026-07-20", 150),
  ],
);

/** #416: on 14 December the card already lists December's ₪64 charge for the 22nd. */
export const listedAheadOnDecember14: RecurringWorld = {
  month: { year: 2026, month: 12 },
  today: "2026-12-14",
  now: new Date("2026-12-14T09:00:00Z"),
  patterns: [series("Invented Gym")],
  rows: [
    debit("Invented Gym", "2026-09-22", 64),
    debit("Invented Gym", "2026-10-22", 64),
    debit("Invented Gym", "2026-11-22", 64),
    debit("Invented Gym", "2026-12-22", 64),
  ],
};

/** #416: arrived on 6 December; on the 28th the card already lists January's for the 6th. */
export const listedAfterMonthEnd: RecurringWorld = {
  month: { year: 2026, month: 12 },
  today: "2026-12-28",
  now: new Date("2026-12-28T09:00:00Z"),
  patterns: [series("Invented Gym")],
  rows: [
    debit("Invented Gym", "2026-10-06", 64),
    debit("Invented Gym", "2026-11-06", 64),
    debit("Invented Gym", "2026-12-06", 64),
    debit("Invented Gym", "2027-01-06", 64),
  ],
};

/** Case 2: this month's charge posted, but uncategorized. */
export const awaitingCategory: RecurringWorld = june(
  "2026-06-15",
  [series("Invented Gym")],
  [
    debit("Invented Gym", "2026-04-02", 150),
    debit("Invented Gym", "2026-05-02", 150),
    debit("Invented Gym", "2026-06-02", 150, { categoryId: null, categoryType: null }),
  ],
);

/** Case 4: one series arrived this month (its next cycle is under 31 days away), one is still due. */
export const nextCycle: RecurringWorld = june(
  "2026-06-15",
  [series("Invented Stream"), series("Invented Phone")],
  [
    debit("Invented Stream", "2026-04-03", 40),
    debit("Invented Stream", "2026-05-03", 40),
    debit("Invented Stream", "2026-06-03", 40),
    debit("Invented Phone", "2026-04-25", 90),
    debit("Invented Phone", "2026-05-25", 90),
  ],
);

/** Case 5: a bill last charged on Jan 31 belongs to February. */
export const lastDayOfMonth: RecurringWorld = {
  month: { year: 2026, month: 2 },
  today: "2026-02-10",
  now: new Date("2026-02-10T09:00:00Z"),
  patterns: [series("Invented Insurance")],
  rows: [
    debit("Invented Insurance", "2025-11-30", 300),
    debit("Invented Insurance", "2025-12-31", 300),
    debit("Invented Insurance", "2026-01-31", 300),
  ],
};

/** Case 5: a bill charged on the 1st of a 31-day month is paid for that month. */
export const firstOfLongMonth: RecurringWorld = {
  month: { year: 2026, month: 1 },
  today: "2026-01-15",
  now: new Date("2026-01-15T09:00:00Z"),
  patterns: [series("Invented Club")],
  rows: [
    debit("Invented Club", "2025-11-01", 200),
    debit("Invented Club", "2025-12-01", 200),
    debit("Invented Club", "2026-01-01", 200),
  ],
};

/** Its calendar due date passed and nothing posted. */
export const late: RecurringWorld = june(
  "2026-06-15",
  [series("Invented Stream")],
  [debit("Invented Stream", "2026-04-10", 40), debit("Invented Stream", "2026-05-10", 40)],
);

/** Longer cadences: due this month (one clamped to June 30, one late), later, and beyond the horizon. */
export const longCadences: RecurringWorld = june(
  "2026-06-15",
  [
    series("Invented Water", "quarterly"),
    series("Invented License", "annual"),
    series("Invented Tax", "quarterly"),
    series("Invented Domain", "annual"),
  ],
  [
    debit("Invented Water", "2025-09-30", 120),
    debit("Invented Water", "2025-12-31", 120),
    debit("Invented Water", "2026-03-31", 120),
    debit("Invented License", "2024-06-05", 500),
    debit("Invented License", "2025-06-05", 500),
    debit("Invented Tax", "2026-01-10", 800),
    debit("Invented Tax", "2026-04-10", 800),
    debit("Invented Domain", "2025-08-01", 60),
  ],
);

/** #362: this month's only posting was reversed, so the series has not arrived. */
export const reversedPosting: RecurringWorld = june(
  "2026-06-13",
  [series("Invented Rent")],
  [
    debit("Invented Rent", "2026-04-10", 4000),
    debit("Invented Rent", "2026-05-10", 4000),
    debit("Invented Rent", "2026-06-10", 4000),
    {
      ...debit("Invented Rent", "2026-06-11", -4000),
      id: "Invented Rent reversal",
    },
  ],
);

/** #381: this month's charge was reversed; only a small same-merchant row stands beside it. */
export const smallRowBesideReversal: RecurringWorld = june(
  "2026-06-17",
  [series("Invented Rent")],
  [
    debit("Invented Rent", "2026-04-06", 4000),
    debit("Invented Rent", "2026-05-06", 4000),
    debit("Invented Rent", "2026-06-06", 4000),
    { ...debit("Invented Rent", "2026-06-08", -4000), id: "Invented Rent reversal" },
    debit("Invented Rent", "2026-06-09", 50),
  ],
);

/** #381: last month's charge on the 28th was reversed on the 2nd of this month. */
export const reversedAcrossMonths: RecurringWorld = {
  month: { year: 2026, month: 7 },
  today: "2026-07-08",
  now: new Date("2026-07-08T09:00:00Z"),
  patterns: [series("Invented Stream")],
  rows: [
    debit("Invented Stream", "2026-04-28", 40),
    debit("Invented Stream", "2026-05-28", 40),
    debit("Invented Stream", "2026-06-28", 40),
    { ...debit("Invented Stream", "2026-07-02", -40), id: "Invented Stream reversal" },
  ],
};

const SHARED_CATEGORY = { categoryId: "cat-shared" };

/**
 * #412, the ticket's example: another merchant's purchase on the 5th, in the
 * series' category and at its amount, refunded on the 8th beside the series'
 * charge on the 6th. The refund takes back the purchase, so the series arrived.
 */
export const refundBesideSeriesCharge: RecurringWorld = june(
  "2026-06-09",
  [series("Invented Stream")],
  [
    debit("Invented Stream", "2026-04-06", 40, SHARED_CATEGORY),
    debit("Invented Stream", "2026-05-06", 40, SHARED_CATEGORY),
    debit("Invented Stream", "2026-06-06", 40, SHARED_CATEGORY),
    debit("Invented Bookshop", "2026-06-05", 40, SHARED_CATEGORY),
    {
      ...debit("Invented Bookshop", "2026-06-08", -40, SHARED_CATEGORY),
      id: "Invented Bookshop refund",
    },
  ],
);

/**
 * #412 across the month boundary: the refunded purchase is dated in the
 * month before, the series' charge on the 2nd is nearer to the refund on the
 * 4th. A reader of the month alone would pair the refund with the charge.
 */
export const refundAcrossMonthBoundary: RecurringWorld = {
  month: { year: 2026, month: 12 },
  today: "2026-12-06",
  now: new Date("2026-12-06T09:00:00Z"),
  patterns: [series("Invented Stream")],
  rows: [
    debit("Invented Stream", "2026-10-02", 40, SHARED_CATEGORY),
    debit("Invented Stream", "2026-11-02", 40, SHARED_CATEGORY),
    debit("Invented Stream", "2026-12-02", 40, SHARED_CATEGORY),
    debit("Invented Bookshop", "2026-11-28", 40, SHARED_CATEGORY),
    {
      ...debit("Invented Bookshop", "2026-12-04", -40, SHARED_CATEGORY),
      id: "Invented Bookshop refund",
    },
  ],
};

/**
 * #412: a flagged settlement lump that still carries the series' category, at
 * its amount, the day after the series' charge, and a bank-worded credit
 * three days later. Every month reader leaves the lump out of the pairing, so
 * the credit takes back the series' charge on every month surface and another
 * merchant's smaller charge is the month's biggest expense. Recurring
 * detection's evidence pairs the lump instead and holds the charge as
 * arrived, a difference that predates #412 (CONTEXT.md "reversed posting").
 */
export const settlementLumpBesideAnotherCharge: RecurringWorld = {
  month: { year: 2026, month: 3 },
  today: "2026-03-14",
  now: new Date("2026-03-14T09:00:00Z"),
  patterns: [series("Invented Stream")],
  rows: [
    debit("Invented Stream", "2026-01-04", 40, SHARED_CATEGORY),
    debit("Invented Stream", "2026-02-04", 40, SHARED_CATEGORY),
    debit("Invented Stream", "2026-03-04", 40, SHARED_CATEGORY),
    debit("Invented Card Bill", "2026-03-05", 40, {
      ...SHARED_CATEGORY,
      reconciliationRole: "settlement_lump",
    }),
    debit("Invented Bakery", "2026-03-06", 25),
    { ...debit("Invented Bank Reversal", "2026-03-08", -40, SHARED_CATEGORY), id: "bank reversal" },
  ],
};

/**
 * #412: six refunds, each of its own merchant's purchase, the first purchase
 * on Feb 28 and each refund on or after the next merchant's purchase. Paired
 * from Mar 1 on, without the Feb 28 purchase, each refund would take the next
 * merchant's purchase and the last the series' Apr 4 charge; every reader
 * pairs over the evidence before the month, so all hold that charge.
 */
export const refundChainPastTheMonthBefore: RecurringWorld = (() => {
  const chain = [
    ["Invented Pharmacy", "2026-02-28", "2026-03-07"],
    ["Invented Garage", "2026-03-06", "2026-03-09"],
    ["Invented Bakery", "2026-03-09", "2026-03-16"],
    ["Invented Bookshop", "2026-03-16", "2026-03-23"],
    ["Invented Florist", "2026-03-23", "2026-03-30"],
    ["Invented Tailor", "2026-03-30", "2026-04-04"],
  ] as const;
  return {
    month: { year: 2026, month: 4 },
    today: "2026-04-05",
    now: new Date("2026-04-05T09:00:00Z"),
    patterns: [series("Invented Stream")],
    rows: [
      debit("Invented Stream", "2026-01-04", 40, SHARED_CATEGORY),
      debit("Invented Stream", "2026-02-04", 40, SHARED_CATEGORY),
      debit("Invented Stream", "2026-03-04", 40, SHARED_CATEGORY),
      debit("Invented Stream", "2026-04-04", 40, SHARED_CATEGORY),
      ...chain.flatMap(([merchant, bought, refunded]) => [
        debit(merchant, bought, 40, SHARED_CATEGORY),
        { ...debit(merchant, refunded, -40, SHARED_CATEGORY), id: `${merchant} refund` },
      ]),
    ],
  };
})();

/** Rolling averages that don't end at the agora, so every surface must share one rounding. */
export const unevenAmounts: RecurringWorld = june(
  "2026-06-15",
  [series("Invented Gym"), series("Invented Stream"), series("Invented Phone")],
  ["Invented Gym", "Invented Stream", "Invented Phone"].flatMap((name) => [
    debit(name, "2026-03-20", 33.33),
    debit(name, "2026-04-20", 33.33),
    debit(name, "2026-05-20", 33.34),
  ]),
);

const DECEMBER = { year: 2026, month: 12 };

/**
 * #400: rent, a phone bill, a gym and a stream, due on Dec 1, 2, 4 and 4 and
 * not posted, seen on Dec 5 after a sync on Nov 28: nothing of December has
 * been read, so none of them can be late yet.
 */
export const decemberUnsynced: RecurringWorld = {
  month: DECEMBER,
  today: "2026-12-05",
  now: new Date("2026-12-05T09:00:00Z"),
  syncs: [{ bank: "discount", finishedAt: new Date("2026-11-28T09:00:00Z") }],
  patterns: [
    series("Invented Rent"),
    series("Invented Phone"),
    series("Invented Gym"),
    series("Invented Stream"),
  ],
  rows: [
    debit("Invented Rent", "2026-10-01", 3000),
    debit("Invented Rent", "2026-11-01", 3000),
    debit("Invented Phone", "2026-10-02", 150),
    debit("Invented Phone", "2026-11-02", 150),
    debit("Invented Gym", "2026-10-04", 120),
    debit("Invented Gym", "2026-11-04", 120),
    debit("Invented Stream", "2026-10-04", 40),
    debit("Invented Stream", "2026-11-04", 40),
  ],
};

/** The same four after a sync on Dec 5 that found none of them. */
export const decemberSynced: RecurringWorld = {
  ...decemberUnsynced,
  syncs: [{ bank: "discount", finishedAt: new Date("2026-12-05T08:00:00Z") }],
};

/** One bank synced on Dec 5, the other last on Nov 28: the oldest governs. */
export const decemberOneBankBehind: RecurringWorld = {
  ...decemberUnsynced,
  syncs: [
    { bank: "discount", finishedAt: new Date("2026-12-05T08:00:00Z") },
    { bank: "max", finishedAt: new Date("2026-11-28T09:00:00Z") },
  ],
};

/** No connected institution has ever synced successfully. */
export const decemberNeverSynced: RecurringWorld = { ...decemberUnsynced, syncs: [] };

/**
 * Seen on Dec 8; the oldest sync finished at 00:30 on Dec 6 in Israel, still
 * Dec 5 in UTC. Water was due Dec 5, the internet bill Dec 6, a club Dec 7.
 */
export const decemberSyncedAfterMidnight: RecurringWorld = {
  month: DECEMBER,
  today: "2026-12-08",
  now: new Date("2026-12-08T09:00:00Z"),
  syncs: [{ bank: "discount", finishedAt: new Date("2026-12-05T22:30:00Z") }],
  patterns: [series("Invented Water"), series("Invented Internet"), series("Invented Club")],
  rows: [
    debit("Invented Water", "2026-10-05", 200),
    debit("Invented Water", "2026-11-05", 200),
    debit("Invented Internet", "2026-10-06", 100),
    debit("Invented Internet", "2026-11-06", 100),
    debit("Invented Club", "2026-10-07", 90),
    debit("Invented Club", "2026-11-07", 90),
  ],
};

const OCTOBER = { year: 2026, month: 10 };

/**
 * #401, the ticket's example: a club last charged Aug 17, seen on Oct 2, the
 * oldest sync on Aug 22. 46 days have passed, but only 5 of them were read.
 */
export const octoberStaleSinceAugust: RecurringWorld = {
  month: OCTOBER,
  today: "2026-10-02",
  now: new Date("2026-10-02T09:00:00Z"),
  syncs: [{ bank: "discount", finishedAt: new Date("2026-08-22T09:00:00Z") }],
  patterns: [series("Invented Club", "monthly", { expectedAmount: 90 })],
  rows: [debit("Invented Club", "2026-07-18", 90), debit("Invented Club", "2026-08-17", 90)],
};

/** The same after a sync on Sep 28 that found no September charge. */
export const octoberSyncedWithoutSeptember: RecurringWorld = {
  ...octoberStaleSinceAugust,
  syncs: [{ bank: "discount", finishedAt: new Date("2026-09-28T09:00:00Z") }],
};

/** One bank synced on Oct 2, the other last on Aug 22: the oldest governs. */
export const octoberOneBankSinceAugust: RecurringWorld = {
  ...octoberStaleSinceAugust,
  syncs: [
    { bank: "discount", finishedAt: new Date("2026-10-02T08:00:00Z") },
    { bank: "max", finishedAt: new Date("2026-08-22T09:00:00Z") },
  ],
};

const clubFee = series("Invented Club", "monthly", { expectedAmount: 700 });
const paidByTransfer = [
  debit("Invented Club", "2026-04-10", 700),
  debit("Invented Club", "2026-05-10", 700),
  debit("Invented Transfer", "2026-06-17", 700, {
    paysSeriesId: clubFee.id,
    settlesOn: "2026-06-10",
  }),
];

/** #444: June's fee, due on the 10th, was paid by a transfer on the 17th that the user linked. */
export const paidAnotherWay: RecurringWorld = june("2026-06-19", [clubFee], paidByTransfer);

/** #444: the month after, with nothing charged in it yet. */
export const monthAfterPaidAnotherWay: RecurringWorld = {
  ...paidAnotherWay,
  month: { year: 2026, month: 7 },
  today: "2026-07-05",
  now: new Date("2026-07-05T09:00:00Z"),
};

/** #446: June's fee, due on the 1st, was paid by a transfer on 31 May. */
export const paidBeforeTheMonth: RecurringWorld = june(
  "2026-06-19",
  [clubFee],
  [
    debit("Invented Club", "2026-04-01", 700),
    debit("Invented Club", "2026-05-01", 700),
    debit("Invented Transfer", "2026-05-31", 700, {
      paysSeriesId: clubFee.id,
      settlesOn: "2026-06-01",
    }),
  ],
);

/** #446: May's fee, due on the 28th, was paid by a transfer on 2 June. */
export const paidAfterTheMonth: RecurringWorld = june(
  "2026-06-19",
  [clubFee],
  [
    debit("Invented Club", "2026-03-28", 700),
    debit("Invented Club", "2026-04-28", 700),
    debit("Invented Transfer", "2026-06-02", 700, {
      paysSeriesId: clubFee.id,
      settlesOn: "2026-05-28",
    }),
  ],
);

/** #400: worlds that move the oldest successful sync against today, each with one success at least. */
export const SYNC_DAY_WORLDS = {
  decemberUnsynced,
  decemberSynced,
  decemberOneBankBehind,
  decemberSyncedAfterMidnight,
  octoberStaleSinceAugust,
  octoberSyncedWithoutSeptember,
  octoberOneBankSinceAugust,
};

export const WORLDS = {
  listedAhead,
  listedAheadOnDecember14,
  awaitingCategory,
  nextCycle,
  lastDayOfMonth,
  firstOfLongMonth,
  late,
  longCadences,
  reversedPosting,
  smallRowBesideReversal,
  reversedAcrossMonths,
  unevenAmounts,
  refundBesideSeriesCharge,
  refundAcrossMonthBoundary,
  settlementLumpBesideAnotherCharge,
  paidAnotherWay,
  monthAfterPaidAnotherWay,
  paidBeforeTheMonth,
  paidAfterTheMonth,
};
