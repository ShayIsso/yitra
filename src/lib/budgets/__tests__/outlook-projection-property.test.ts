import { describe, it, expect } from "vitest";
import {
  monthOutlook,
  type MonthOutlook,
  type MonthOutlookInput,
  type OutlookRecurringCharge,
  type OutlookRow,
} from "@/lib/budgets";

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

function randomMonth(seed: number): MonthOutlookInput {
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
      amount: sum,
      expectedDate: chance(0.1) ? `${year}-${pad(month)}-01` : date(expectedDay),
      arrived: false,
      awaitingCategory: false,
      cadence: pick(["monthly", "monthly", "quarterly", "annual"] as const),
    };
    const postedDay = int(1, todayDay);
    if (chance(0.5)) {
      const posting = add(postedDay, -sum, { categoryId: category });
      charge.arrived = true;
      charge.expectedDate = posting.date;
      charge.postingIds = [posting.id];
      // Reversed, often after the data day.
      if (chance(0.4))
        add(Math.min(todayDay, postedDay + int(0, 7)), sum, { categoryId: category });
    } else if (chance(0.2)) {
      charge.awaitingCategory = true;
      charge.expectedDate = date(postedDay);
    }
    recurring.push(charge);
  }

  const usual = int(2_000, 30_000);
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
    credentialCount: int(1, 3),
    sync: { running: false, banksDone: 0 },
  };
}

const agorot = (shekels: number) => Math.round(shekels * 100);

type Active = Extract<MonthOutlook, { state: "active" }>;

function eachActive(check: (o: Active, seed: number) => void) {
  let projected = 0;
  for (let seed = 1; seed <= 3000; seed++) {
    const outlook = monthOutlook(randomMonth(seed));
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
