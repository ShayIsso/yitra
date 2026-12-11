import { describe, it, expect } from "vitest";
import { syncDayOf } from "@/lib/calendar";
import {
  assessSeries,
  type PersistedRecurringPattern,
  type SeriesProjection,
} from "@/lib/recurring-detection";
import {
  toSubscriptionRow,
  toSubscriptionRows,
  sortSubscriptionRows,
  filterSubscriptionRows,
  visibleFilters,
  type AnomalyAlerts,
  type SubscriptionRow,
} from "../rows";

const TODAY = new Date("2026-03-15T10:30:00.000Z");

function pattern(overrides: Partial<PersistedRecurringPattern> = {}): PersistedRecurringPattern {
  return {
    id: "p1",
    merchant: "STREAMBOX",
    displayName: null,
    expectedAmount: 39.9,
    cadence: "monthly",
    occurrenceDates: [],
    lastMatchedTxnId: "",
    patternFingerprint: "fp",
    nextExpectedDate: new Date("2020-01-01T00:00:00.000Z"),
    status: "active",
    confirmedAt: null,
    ...overrides,
  };
}

function projection(
  lastCharge: string,
  projected: string,
  silenceDays: number,
  isLive = true,
): SeriesProjection {
  return {
    patternId: "p1",
    isLive,
    evidence: {
      lastObservedChargeDate: new Date(`${lastCharge}T00:00:00.000Z`),
      projectedDate: new Date(`${projected}T00:00:00.000Z`),
      silenceDays,
      observedAmount: 39.9,
    },
  };
}

describe("toSubscriptionRow liveness", () => {
  it("projects a live series' next charge ahead of today with the days left", () => {
    const row = toSubscriptionRow(
      pattern(),
      projection("2026-03-01", "2026-03-31", 14),
      TODAY,
      syncDayOf(TODAY),
    );
    expect(row.projectedDate).toBe("2026-03-31");
    expect(row.liveness).toEqual({
      kind: "upcoming",
      projectedDate: "2026-03-31",
      lastChargeDate: "2026-03-01",
      daysUntil: 16,
    });
  });

  it("reads a projection that lands today as due today, not late", () => {
    const row = toSubscriptionRow(
      pattern(),
      projection("2026-02-13", "2026-03-15", 30),
      TODAY,
      syncDayOf(TODAY),
    );
    expect(row.liveness).toMatchObject({ kind: "upcoming", daysUntil: 0 });
  });

  it("keeps a live series whose projected date has passed in the synced data as expected, never late", () => {
    const row = toSubscriptionRow(
      pattern(),
      projection("2026-02-08", "2026-03-10", 35),
      TODAY,
      syncDayOf(TODAY),
    );
    expect(row.projectedDate).toBe("2026-03-10");
    expect(row.liveness).toEqual({
      kind: "passed",
      projectedDate: "2026-03-10",
      lastChargeDate: "2026-02-08",
    });
  });

  describe("a projected charge in days nobody has read (#401)", () => {
    // Last charged Oct 20, so projected for Nov 19; seen on Dec 5.
    const DEC_5 = new Date("2026-12-05T00:00:00.000Z");
    const live = projection("2026-10-20", "2026-11-19", 5);
    const rowSyncedOn = (syncDay: string | null) =>
      toSubscriptionRow(pattern(), live, DEC_5, syncDay === null ? null : { israelDay: syncDay });

    it("is unsynced, with the sync day, when the last sync predates the projected charge", () => {
      const row = rowSyncedOn("2026-10-25");
      expect(row.projectedDate).toBe("2026-11-19");
      expect(row.liveness).toEqual({
        kind: "unsynced",
        projectedDate: "2026-11-19",
        syncDay: "2026-10-25",
      });
    });

    it("is unsynced when the sync ran on the projected day itself: the charge may post after it", () => {
      expect(rowSyncedOn("2026-11-19").liveness).toMatchObject({ kind: "unsynced" });
    });

    it("is passed once the data covers the projected day", () => {
      expect(rowSyncedOn("2026-11-20").liveness).toMatchObject({ kind: "passed" });
      expect(rowSyncedOn("2026-12-01").liveness).toMatchObject({ kind: "passed" });
    });

    it("is unsynced, with no day, when nothing has ever synced", () => {
      expect(rowSyncedOn(null).liveness).toEqual({
        kind: "unsynced",
        projectedDate: "2026-11-19",
        syncDay: null,
      });
    });

    it("keeps a next charge still ahead of today upcoming, counted from today, whatever the sync day", () => {
      const ahead = projection("2026-11-20", "2026-12-20", 5);
      for (const syncDay of [null, { israelDay: "2026-10-25" }, { israelDay: "2026-12-05" }]) {
        expect(toSubscriptionRow(pattern(), ahead, DEC_5, syncDay).liveness).toEqual({
          kind: "upcoming",
          projectedDate: "2026-12-20",
          lastChargeDate: "2026-11-20",
          daysUntil: 15,
        });
      }
    });
  });

  it("gives a dead series no projected charge, only its silence since the last charge", () => {
    const row = toSubscriptionRow(
      pattern(),
      projection("2026-01-10", "2026-02-09", 64, false),
      TODAY,
      syncDayOf(TODAY),
    );
    expect(row.projectedDate).toBeNull();
    expect(row.liveness).toEqual({ kind: "silent", lastChargeDate: "2026-01-10" });
  });

  it("says so when the window holds no matching charge at all", () => {
    const row = toSubscriptionRow(
      pattern(),
      { patternId: "p1", isLive: false, evidence: null },
      TODAY,
      syncDayOf(TODAY),
    );
    expect(row.projectedDate).toBeNull();
    expect(row.liveness).toEqual({ kind: "no-evidence" });
  });

  describe("the page's rows, on the Israel calendar day (#376)", () => {
    const rowAfterLastCharge = (lastCharge: string) => {
      const txns = [{ id: "t1", description: "STREAMBOX", chargedAmount: -39.9, date: lastCharge }];
      // 00:30 on Dec 7 in Israel, still Dec 6 in UTC.
      const assessment = assessSeries(
        [pattern()],
        txns,
        new Date("2026-12-06T22:30:00Z"),
        syncDayOf(new Date("2026-12-06T22:30:00Z")),
      );
      const [row] = toSubscriptionRows([pattern()], assessment);
      return row;
    };

    it("counts the days left from the new Israel day", () => {
      expect(rowAfterLastCharge("2026-11-08").liveness).toEqual({
        kind: "upcoming",
        projectedDate: "2026-12-08",
        lastChargeDate: "2026-11-08",
        daysUntil: 1,
      });
    });

    it("reads a charge projected for the Israel day before as passed, not due today", () => {
      expect(rowAfterLastCharge("2026-11-06").liveness).toEqual({
        kind: "passed",
        projectedDate: "2026-12-06",
        lastChargeDate: "2026-11-06",
      });
    });
  });

  it("carries the pattern's identity, amount, cadence and status through", () => {
    const row = toSubscriptionRow(
      pattern({ displayName: "Streambox", status: "paused", cadence: "annual" }),
      projection("2026-03-01", "2027-03-01", 14),
      TODAY,
      syncDayOf(TODAY),
    );
    expect(row).toMatchObject({
      id: "p1",
      merchant: "STREAMBOX",
      displayName: "Streambox",
      expectedAmount: 39.9,
      cadence: "annual",
      status: "paused",
    });
  });
});

describe("rows and alerts on any sync day (#401)", () => {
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
  const DAY = 86_400_000;
  const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

  it("never raises a missed payment or a dormant series on a row whose charge is in unread days", () => {
    const now = new Date("2026-12-05T09:00:00Z");
    const today = Date.UTC(2026, 11, 5);
    const cadences = ["monthly", "quarterly", "annual"] as const;
    const seen = { unsynced: 0, passed: 0, missed: 0, dormant: 0 };
    for (let seed = 1; seed <= 400; seed += 1) {
      const next = rng(seed);
      const p = pattern({ cadence: cadences[Math.floor(next() * 3)] });
      const lastCharge = iso(today - Math.floor(next() * 600) * DAY);
      const txns = [{ id: "t1", description: "STREAMBOX", chargedAmount: -39.9, date: lastCharge }];
      const roll = next();
      const syncDay =
        roll < 0.1
          ? null
          : { israelDay: iso(roll < 0.2 ? today : today - Math.floor(next() * 120) * DAY) };
      const assessment = assessSeries([p], txns, now, syncDay);
      const [r] = toSubscriptionRows([p], assessment);
      const verdicts = {
        missed: assessment.alerts.missedPayments.length > 0,
        dormant: assessment.alerts.dormant.length > 0,
      };
      const where = `seed ${seed}`;
      if (r.liveness.kind === "unsynced" || syncDay === null) {
        expect(verdicts, where).toEqual({ missed: false, dormant: false });
      }
      if (verdicts.missed) expect(r.liveness.kind, where).toBe("passed");
      if (r.liveness.kind === "unsynced" || r.liveness.kind === "passed")
        seen[r.liveness.kind] += 1;
      if (verdicts.missed) seen.missed += 1;
      if (verdicts.dormant) seen.dormant += 1;
    }
    for (const count of Object.values(seen)) expect(count).toBeGreaterThan(10);
  });
});

function row(id: string, overrides: Partial<SubscriptionRow> = {}): SubscriptionRow {
  return {
    id,
    merchant: id.toUpperCase(),
    displayName: null,
    expectedAmount: 10,
    cadence: "monthly",
    projectedDate: "2026-03-20",
    liveness: { kind: "no-evidence" },
    status: "active",
    confirmedAt: null,
    ...overrides,
  };
}

const NO_ALERTS: AnomalyAlerts = {
  priceChanges: [],
  missedPayments: [],
  newlyDetected: [],
  dormant: [],
};

describe("sortSubscriptionRows", () => {
  const rows = [
    row("a", { expectedAmount: 30, projectedDate: "2026-03-25" }),
    row("b", { expectedAmount: 10, projectedDate: null }),
    row("c", { expectedAmount: 20, projectedDate: "2026-03-18" }),
  ];

  it("orders by next charge, rows without one last in either direction", () => {
    expect(sortSubscriptionRows(rows, "projectedDate", "asc").map((r) => r.id)).toEqual([
      "c",
      "a",
      "b",
    ]);
    expect(sortSubscriptionRows(rows, "projectedDate", "desc").map((r) => r.id)).toEqual([
      "a",
      "c",
      "b",
    ]);
  });

  it("orders by expected amount", () => {
    expect(sortSubscriptionRows(rows, "expectedAmount", "desc").map((r) => r.id)).toEqual([
      "a",
      "c",
      "b",
    ]);
  });
});

describe("filterSubscriptionRows", () => {
  const alerts: AnomalyAlerts = {
    ...NO_ALERTS,
    dormant: [
      {
        type: "dormant",
        patternId: "d",
        merchant: "D",
        lastObservedChargeDate: null,
        silenceDays: null,
        cadence: "monthly",
      },
    ],
    priceChanges: [
      {
        type: "price_change",
        patternId: "p",
        merchant: "P",
        oldAmount: 10,
        newAmount: 12,
        pctChange: 0.2,
      },
    ],
  };
  const rows = [row("d"), row("p"), row("x", { status: "paused" })];

  it("shows dormant series only under the dormant filter", () => {
    expect(filterSubscriptionRows(rows, alerts, "all").map((r) => r.id)).toEqual(["p", "x"]);
    expect(filterSubscriptionRows(rows, alerts, "dormant").map((r) => r.id)).toEqual(["d"]);
  });

  it("narrows to one alert kind or to active series", () => {
    expect(filterSubscriptionRows(rows, alerts, "price_change").map((r) => r.id)).toEqual(["p"]);
    expect(filterSubscriptionRows(rows, alerts, "active").map((r) => r.id)).toEqual(["p"]);
  });

  it("offers a filter per alert kind that has alerts, beside all and active", () => {
    expect(visibleFilters(alerts)).toEqual(["all", "price_change", "dormant", "active"]);
    expect(visibleFilters(NO_ALERTS)).toEqual([]);
  });
});
