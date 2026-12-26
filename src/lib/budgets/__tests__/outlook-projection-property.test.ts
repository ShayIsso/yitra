import { describe, it, expect } from "vitest";
import {
  monthOutlook,
  type MonthOutlook,
  type OutlookRecurringCharge,
  type OutlookRow,
} from "@/lib/budgets";
import { outlookInput } from "./recurring-world";

/**
 * The month outlook's projection over random months (#373): stale data days
 * with debits, credits and recurring postings after them, fresher institutions'
 * rows, reversed postings and rows the bank lists ahead. Seeded, so a failure
 * names a reproducible case. All figures and names invented.
 */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const MONTHS = [
  { year: 2026, month: 2, days: 28 },
  { year: 2026, month: 6, days: 30 },
  { year: 2026, month: 7, days: 31 },
];
const CATEGORIES = ["groceries", "utilities", "shopping"];

const pad = (n: number) => String(n).padStart(2, "0");

type OutlookWorld = Parameters<typeof outlookInput>[0];

function randomMonth(seed: number): OutlookWorld {
  const random = rng(seed);
  const int = (lo: number, hi: number) => lo + Math.floor(random() * (hi - lo + 1));
  const pick = <T>(items: readonly T[]): T => items[int(0, items.length - 1)];
  const chance = (p: number) => random() < p;
  const amount = () => int(1, 400_000) / 100;

  const { year, month, days } = pick(MONTHS);
  const date = (day: number) => `${year}-${pad(month)}-${pad(day)}`;
  const todayDay = int(1, days);
  const today = date(todayDay);

  // The oldest institution's sync: before the month, on or before today, or a clock ahead.
  const syncedDay = chance(0.15) ? null : chance(0.1) ? todayDay + int(0, 3) : int(1, todayDay);
  const lastSuccessfulSyncAt =
    syncedDay === null
      ? new Date(Date.UTC(year, month - 1, 1) - int(1, 20) * 86_400_000)
      : new Date(Date.UTC(year, month - 1, syncedDay, 6));
  const dataDay = syncedDay === null ? 0 : Math.min(syncedDay, todayDay);

  let id = 0;
  const rows: OutlookRow[] = [];
  const add = (day: number, chargedAmount: number, over: Partial<OutlookRow> = {}) => {
    id += 1;
    const row: OutlookRow = {
      id: `row-${id}`,
      date: date(day),
      description: `חנות לדוגמה ${id}`,
      chargedAmount,
      categoryId: pick(CATEGORIES),
      categoryType: "expense",
      reconciliationRole: null,
      ...over,
    };
    rows.push(row);
    return row;
  };

  // Rows up to the data day, then a fresher institution's after it, some dated ahead of today.
  for (let i = int(0, 8); i > 0; i--) add(int(1, Math.max(1, dataDay)), -amount());
  for (let i = int(0, 6); i > 0; i--) {
    const day = Math.min(days, int(dataDay + 1, todayDay + 3));
    const credit = chance(0.35);
    add(day, credit ? amount() : -amount(), {
      categoryType: pick(["expense", "expense", "expense", "income", "transfer", null] as const),
    });
  }
  // A purchase refunded later in the month.
  if (chance(0.4)) {
    const sum = amount();
    const day = int(1, todayDay);
    add(day, -sum);
    add(Math.min(days, int(day, todayDay)), sum);
  }

  const recurring: OutlookRecurringCharge[] = [];
  for (let i = int(0, 4); i > 0; i--) {
    const sum = int(10_000, 500_000) / 100;
    const category = `bills-${i}`;
    const expectedDay = int(1, days);
    const charge: OutlookRecurringCharge = {
      id: `series-${i}`,
      name: "Invented Bill",
      amount: sum,
      expectedDate: chance(0.1) ? `${year}-${pad(month)}-01` : date(expectedDay),
      arrived: false,
      awaitingCategory: false,
      cadence: pick(["monthly", "monthly", "quarterly", "annual"] as const),
    };
    const postedDay = int(1, todayDay);
    if (chance(0.5)) {
      // One to three postings (a duplicate, a correction), each possibly reversed,
      // often after the data day, and possibly posted again after its reversal.
      const postingIds: string[] = [];
      let latest = postedDay;
      for (let p = int(1, 3); p > 0; p--) {
        const day = int(postedDay, todayDay);
        postingIds.push(add(day, -sum, { categoryId: category }).id);
        latest = Math.max(latest, day);
        if (chance(0.4)) {
          const reversedOn = Math.min(todayDay, day + int(0, 7));
          add(reversedOn, sum, { categoryId: category });
          if (chance(0.5)) {
            const againOn = int(reversedOn, todayDay);
            postingIds.push(add(againOn, -sum, { categoryId: category }).id);
            latest = Math.max(latest, againOn);
          }
        }
      }
      charge.arrived = true;
      charge.postingIds = postingIds;
      charge.expectedDate = date(latest);
    } else if (chance(0.2)) {
      charge.awaitingCategory = true;
      charge.expectedDate = date(postedDay);
    }
    recurring.push(charge);
  }

  const usual = int(2_000, 30_000);
  const freshestSuccessfulSyncAt = chance(0.5)
    ? lastSuccessfulSyncAt
    : new Date(Date.UTC(year, month - 1, int(Math.max(1, dataDay), todayDay), 7));
  return {
    month: { year, month },
    today,
    now: new Date(Date.UTC(year, month - 1, todayDay, 9)),
    target: int(1_000, 30_000),
    rows,
    recurring,
    history: [1, 2, 3].map((back) => ({
      month: { year: month - back > 0 ? year : year - 1, month: ((month - back + 11) % 12) + 1 },
      expenses: chance(0.05) ? 0 : usual,
    })),
    historyCompleteSince: "2024-01-01",
    lastSuccessfulSyncAt,
    freshestSuccessfulSyncAt,
    credentialCount: int(1, 3),
    sync: { running: false, banksDone: 0 },
  };
}

const agorot = (shekels: number) => Math.round(shekels * 100);

type Active = Extract<MonthOutlook, { state: "active" }>;

function eachActive(check: (o: Active, seed: number) => void) {
  let projected = 0;
  for (let seed = 1; seed <= 3000; seed++) {
    const outlook = monthOutlook(outlookInput(randomMonth(seed)));
    if (outlook.state !== "active" || outlook.projection === null) continue;
    projected += 1;
    check(outlook, seed);
  }
  expect(projected).toBeGreaterThan(2000);
}

describe("monthOutlook — projection properties over random months", () => {
  it("never ends the month below spent plus recurring still due", () => {
    eachActive((o, seed) => {
      expect(agorot(o.projection!.total), `seed ${seed}`).toBeGreaterThanOrEqual(
        agorot(o.spent) + agorot(o.dueRecurring),
      );
    });
  });

  it("ends over the target whenever the month is already over it", () => {
    eachActive((o, seed) => {
      if (o.overBy !== null) {
        expect(agorot(o.projection!.total), `seed ${seed}`).toBeGreaterThan(agorot(o.target));
      }
    });
  });

  it("states a crossing exactly when a month not yet over ends over the target", () => {
    eachActive((o, seed) => {
      const endsOver = agorot(o.projection!.total) > agorot(o.target);
      expect(o.crossingDate !== null, `seed ${seed}`).toBe(o.overBy === null && endsOver);
    });
  });

  it("never falls after the data day", () => {
    eachActive((o, seed) => {
      const after = o.projection!.projected.slice(o.dataDay === null ? 0 : 1);
      after.forEach((cum, i) => {
        if (i > 0) expect(cum, `seed ${seed} day ${i}`).toBeGreaterThanOrEqual(after[i - 1]);
      });
    });
  });
});

/**
 * One random stale month twice, with no other rows after the data day: a
 * recurring charge posted on or before the data day, and the same month where
 * that posting was reversed after the data day and the charge posted again,
 * in either order. Either way it was charged once.
 */
function correctedCharge(seed: number): [OutlookWorld, OutlookWorld] | null {
  const world = randomMonth(seed);
  const random = rng(seed * 7919);
  const int = (lo: number, hi: number) => lo + Math.floor(random() * (hi - lo + 1));
  const todayDay = Number(world.today.slice(8, 10));
  const synced = world.lastSuccessfulSyncAt!.toISOString().slice(0, 10);
  if (synced.slice(0, 7) !== world.today.slice(0, 7)) return null;
  const dataDay = Math.min(Number(synced.slice(8, 10)), todayDay);
  if (dataDay >= todayDay) return null;

  const prefix = world.today.slice(0, 8);
  const dated = (day: number) => `${prefix}${pad(day)}`;
  const rent = (id: string, day: number, chargedAmount: number): OutlookRow => ({
    id,
    date: dated(day),
    description: "דירה לדוגמה",
    chargedAmount,
    categoryId: "rent",
    categoryType: "expense",
    reconciliationRole: null,
  });
  const amount = int(50_000, 600_000) / 100;
  const posted = rent("rent-posted", int(Math.max(1, dataDay - 6), dataDay), -amount);
  const reversal = rent(
    "rent-reversal",
    int(dataDay + 1, Math.min(todayDay, Number(posted.date.slice(8, 10)) + 7)),
    amount,
  );
  const again = rent("rent-again", int(dataDay + 1, todayDay), -amount);
  const series = (expectedDate: string, postingIds: string[]): OutlookRecurringCharge => ({
    id: "series-rent",
    name: "Invented Bill",
    amount,
    expectedDate,
    arrived: true,
    awaitingCategory: false,
    cadence: "monthly",
    postingIds,
  });

  const known = world.rows.filter((r) => r.date <= dated(dataDay) || r.date > world.today);
  return [
    { ...world, rows: [...known, posted], recurring: [series(posted.date, [posted.id])] },
    {
      ...world,
      rows: [...known, posted, reversal, again],
      recurring: [series(again.date, [posted.id, again.id])],
    },
  ];
}

describe("monthOutlook — a corrected recurring charge over random stale months", () => {
  it("ends the month where the same charge posted once would", () => {
    let compared = 0;
    for (let seed = 1; seed <= 3000; seed++) {
      const pair = correctedCharge(seed);
      if (pair === null) continue;
      const [once, corrected] = pair.map((input) => monthOutlook(outlookInput(input)));
      if (once.state !== "active" || corrected.state !== "active") continue;
      if (once.projection === null || corrected.projection === null) continue;
      compared += 1;
      expect(agorot(corrected.projection.total), `seed ${seed}`).toBe(
        agorot(once.projection.total),
      );
    }
    expect(compared).toBeGreaterThan(1000);
  });
});

/**
 * One random stale month twice, its rows after the data day kept: a recurring
 * series the data day saw post twice in different amounts, both postings
 * reversed after the data day, each amount's reversal on its own day. The
 * second month swaps which amount posted first; each lists the postings in
 * either order. Null when neither posting is nearer the series amount, since a tie
 * goes to the earlier posting by design.
 */
function swappedPostings(seed: number): [OutlookWorld, OutlookWorld] | null {
  const world = randomMonth(seed);
  const random = rng(seed * 104_729);
  const int = (lo: number, hi: number) => lo + Math.floor(random() * (hi - lo + 1));
  const todayDay = Number(world.today.slice(8, 10));
  const synced = world.lastSuccessfulSyncAt!.toISOString().slice(0, 10);
  if (synced.slice(0, 7) !== world.today.slice(0, 7)) return null;
  const dataDay = Math.min(Number(synced.slice(8, 10)), todayDay);
  if (dataDay >= todayDay) return null;

  const prefix = world.today.slice(0, 8);
  const dated = (day: number) => `${prefix}${pad(day)}`;
  let id = 0;
  const rent = (day: number, chargedAmount: number): OutlookRow => ({
    id: `rent-${(id += 1)}`,
    date: dated(day),
    description: "דירה לדוגמה",
    chargedAmount,
    categoryId: "rent",
    categoryType: "expense",
    reconciliationRole: null,
  });
  const seriesAmount = int(50_000, 600_000) / 100;
  const near = () => Math.max(0.01, seriesAmount + int(-30_000, 30_000) / 100);
  const [first, second] = [near(), near()];
  const gap = (amount: number) => Math.abs(agorot(amount) - agorot(seriesAmount));
  if (agorot(first) === agorot(second) || gap(first) === gap(second)) return null;

  const earlyDay = int(Math.max(1, dataDay - 6), dataDay);
  const lateDay = int(earlyDay, dataDay);
  // The same two reversal rows in both months: each amount's reversal keeps its
  // day, within the window of either posting, wherever that amount posted.
  const reversedOn = () => int(Math.max(dataDay + 1, lateDay), Math.min(todayDay, earlyDay + 7));
  const reversals = [first, second].map((amount) => rent(reversedOn(), amount));

  const month = (early: number, late: number, listing: "by-date" | "reversed") => {
    const postings = [rent(earlyDay, -early), rent(lateDay, -late)];
    const postingIds = postings.map((p) => p.id);
    const charge: OutlookRecurringCharge = {
      id: "series-rent",
      name: "Invented Bill",
      amount: seriesAmount,
      expectedDate: postings[1].date,
      arrived: true,
      awaitingCategory: false,
      cadence: "monthly",
      postingIds: listing === "by-date" ? postingIds : postingIds.reverse(),
    };
    return {
      ...world,
      rows: [...world.rows, ...postings, ...reversals],
      recurring: [...world.recurring, charge],
    };
  };
  const listing = () => (random() < 0.5 ? "by-date" : "reversed");
  return [month(first, second, listing()), month(second, first, listing())];
}

describe("monthOutlook — two reversed postings of a series over random stale months", () => {
  it("ends the month in the same place whichever amount posted first", () => {
    let compared = 0;
    for (let seed = 1; seed <= 3000; seed++) {
      const pair = swappedPostings(seed);
      if (pair === null) continue;
      const [one, other] = pair.map((input) => monthOutlook(outlookInput(input)));
      if (one.state !== "active" || other.state !== "active") continue;
      if (one.projection === null || other.projection === null) continue;
      compared += 1;
      expect(agorot(other.projection.total), `seed ${seed}`).toBe(agorot(one.projection.total));
    }
    expect(compared).toBeGreaterThan(1000);
  });
});
