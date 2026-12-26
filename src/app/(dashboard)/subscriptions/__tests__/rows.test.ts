import { describe, it, expect } from "vitest";
import { syncDayOf } from "@/lib/calendar";
import {
  assessSeries,
  type DetectionTransaction,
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
      lastChargeDay: new Date(`${lastCharge}T00:00:00.000Z`),
      lastChargeThroughToday: new Date(`${lastCharge}T00:00:00.000Z`),
      projectedDate: new Date(`${projected}T00:00:00.000Z`),
      silenceDays,
      observedAmount: 39.9,
    },
    paidAnotherWay: [],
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
    // Last charged Aug 17, so projected for Sep 16; seen on Oct 2.
    const OCT_2 = new Date("2026-10-02T00:00:00.000Z");
    const live = projection("2026-08-17", "2026-09-16", 5);
    const rowSyncedOn = (syncDay: string | null) =>
      toSubscriptionRow(pattern(), live, OCT_2, syncDay === null ? null : { israelDay: syncDay });

    it("is unsynced, with the sync day, when the last sync predates the projected charge", () => {
      const row = rowSyncedOn("2026-08-22");
      expect(row.projectedDate).toBe("2026-09-16");
      expect(row.liveness).toEqual({
        kind: "unsynced",
        projectedDate: "2026-09-16",
        syncDay: "2026-08-22",
      });
    });

    it("is unsynced when the sync ran on the projected day itself: the charge may post after it", () => {
      expect(rowSyncedOn("2026-09-16").liveness).toMatchObject({ kind: "unsynced" });
    });

    it("is passed once the data covers the projected day", () => {
      expect(rowSyncedOn("2026-09-17").liveness).toMatchObject({ kind: "passed" });
      expect(rowSyncedOn("2026-09-28").liveness).toMatchObject({ kind: "passed" });
    });

    it("is unsynced, with no day, when nothing has ever synced", () => {
      expect(rowSyncedOn(null).liveness).toEqual({
        kind: "unsynced",
        projectedDate: "2026-09-16",
        syncDay: null,
      });
    });

    it("keeps a next charge still ahead of today upcoming, counted from today, whatever the sync day", () => {
      const ahead = projection("2026-09-17", "2026-10-17", 5);
      for (const syncDay of [null, { israelDay: "2026-08-22" }, { israelDay: "2026-10-02" }]) {
        expect(toSubscriptionRow(pattern(), ahead, OCT_2, syncDay).liveness).toEqual({
          kind: "upcoming",
          projectedDate: "2026-10-17",
          lastChargeDate: "2026-09-17",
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
      { patternId: "p1", isLive: false, evidence: null, paidAnotherWay: [] },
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
    const now = new Date("2026-10-02T09:00:00Z");
    const today = Date.UTC(2026, 9, 2);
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

describe("a charge the bank lists ahead is the next payment, not the last charge (#416)", () => {
  // A monthly ₪64 charge on the 22nd; the card already lists December's.
  const gym = pattern({ merchant: "INVENTED GYM", expectedAmount: 64 });
  const charge = (date: string) => ({
    id: `gym@${date}`,
    description: "INVENTED GYM",
    chargedAmount: -64,
    date,
  });
  const rowOn = (now: Date, dates: string[], syncDay = syncDayOf(now)) => {
    const txns = dates.map(charge);
    const [r] = toSubscriptionRows([gym], assessSeries([gym], txns, now, syncDay));
    return r;
  };
  const DEC_14 = new Date("2026-12-14T09:00:00Z");

  it("on 14 December reads 22 December, in 8 days, last charged 22 November", () => {
    const r = rowOn(DEC_14, ["2026-09-22", "2026-10-22", "2026-11-22", "2026-12-22"]);
    expect(r.projectedDate).toBe("2026-12-22");
    expect(r.liveness).toEqual({
      kind: "upcoming",
      projectedDate: "2026-12-22",
      lastChargeDate: "2026-11-22",
      daysUntil: 8,
    });
  });

  it("reads a posting dated today as the last charge, not one listed ahead", () => {
    const DEC_22 = new Date("2026-12-22T09:00:00Z");
    expect(rowOn(DEC_22, ["2026-10-22", "2026-11-22", "2026-12-22"]).liveness).toEqual({
      kind: "upcoming",
      projectedDate: "2027-01-21",
      lastChargeDate: "2026-12-22",
      daysUntil: 30,
    });
  });

  it("names the earliest charge listed ahead as the next payment when the bank lists several", () => {
    const r = rowOn(DEC_14, ["2026-10-22", "2026-11-22", "2026-12-22", "2027-01-22"]);
    expect(r.liveness).toEqual({
      kind: "upcoming",
      projectedDate: "2026-12-22",
      lastChargeDate: "2026-11-22",
      daysUntil: 8,
    });
  });

  it("names no last charge when every charge in the data is listed ahead", () => {
    expect(rowOn(DEC_14, ["2026-12-22", "2027-01-22"]).liveness).toEqual({
      kind: "upcoming",
      projectedDate: "2026-12-22",
      lastChargeDate: null,
      daysUntil: 8,
    });
  });

  it("keeps the series live with no alert while the charge it lists ahead follows a long silence", () => {
    // 52 days since 22 October, past the monthly death threshold, but December's is listed.
    const txns = ["2026-08-22", "2026-09-22", "2026-10-22", "2026-12-22"].map(charge);
    const assessment = assessSeries([gym], txns, DEC_14, syncDayOf(DEC_14));
    expect(assessment.projections[0].isLive).toBe(true);
    expect(assessment.alerts.missedPayments).toEqual([]);
    expect(assessment.alerts.dormant).toEqual([]);
    expect(toSubscriptionRows([gym], assessment)[0].liveness).toEqual({
      kind: "upcoming",
      projectedDate: "2026-12-22",
      lastChargeDate: "2026-10-22",
      daysUntil: 8,
    });
  });

  describe("on a stale sync (#401)", () => {
    const SYNCED_DEC_4 = { israelDay: "2026-12-04" };

    it("keeps a charge listed ahead of today the next payment, counted from today, never unsynced", () => {
      const r = rowOn(DEC_14, ["2026-10-22", "2026-11-22", "2026-12-22"], SYNCED_DEC_4);
      expect(r.liveness).toEqual({
        kind: "upcoming",
        projectedDate: "2026-12-22",
        lastChargeDate: "2026-11-22",
        daysUntil: 8,
      });
    });

    it("reads a row dated after the sync day but on or before today as the last charge", () => {
      // Listed ahead when the sync ran on 4 December; its day has come by the 14th.
      const r = rowOn(DEC_14, ["2026-10-08", "2026-11-08", "2026-12-08"], SYNCED_DEC_4);
      expect(r.liveness).toEqual({
        kind: "upcoming",
        projectedDate: "2027-01-07",
        lastChargeDate: "2026-12-08",
        daysUntil: 24,
      });
    });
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
    paidAnotherWay: [],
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

describe("paid another way (#444)", () => {
  const NOW = new Date("2026-06-19T09:00:00Z");
  const charge = (
    date: string,
    over: Partial<DetectionTransaction> = {},
  ): DetectionTransaction => ({
    id: `club@${date}`,
    description: "invented club",
    chargedAmount: -700,
    date,
    ...over,
  });
  const club = pattern({ merchant: "invented club", expectedAmount: 700 });
  const rowOn = (now: Date, txns: DetectionTransaction[], over = {}) => {
    const p = { ...club, ...over };
    return toSubscriptionRows([p], assessSeries([p], txns, now, syncDayOf(now)))[0];
  };
  const own = [charge("2026-04-10"), charge("2026-05-10")];
  const transfer = charge("2026-06-17", {
    id: "transfer",
    description: "invented transfer",
    customDescription: "June fee",
    paysSeriesId: club.id,
  });

  it("names the linked payment on the row, by the name the user gave it", () => {
    expect(rowOn(NOW, own).paidAnotherWay).toEqual([]);
    expect(rowOn(NOW, [...own, transfer]).paidAnotherWay).toEqual([
      {
        transactionId: "transfer",
        description: "June fee",
        date: "2026-06-17",
        settlesOn: null,
        amount: 700,
      },
    ]);
  });

  it("says which charge it settled, when that was due on another day (#446)", () => {
    const settles = (settlesOn: string) =>
      rowOn(NOW, [...own, { ...transfer, settlesOn }]).paidAnotherWay[0].settlesOn;
    expect(settles("2026-06-10")).toBe("2026-06-10");
    expect(settles("2026-06-17")).toBeNull();
  });

  it("keeps naming it after the usual charge arrives, so the link can still be undone", () => {
    const late = [...own, transfer, charge("2026-06-20")];
    const names = (day: string, txns = late) =>
      rowOn(new Date(`${day}T09:00:00Z`), txns).paidAnotherWay.map((p) => p.transactionId);
    expect(names("2026-06-21")).toEqual(["transfer"]);
    expect(names("2026-08-16")).toEqual(["transfer"]);
    expect(names("2026-08-17")).toEqual([]);
  });

  it("keeps naming an old one while it is the series' last charge", () => {
    const old = { ...transfer, date: "2026-05-20" };
    const names = (txns: DetectionTransaction[]) =>
      rowOn(new Date("2026-09-19T09:00:00Z"), txns).paidAnotherWay.map((p) => p.transactionId);
    expect(names([...own, old])).toEqual(["transfer"]);
    expect(names([...own, old, charge("2026-06-10")])).toEqual([]);
  });

  it("names a link whose transaction was reversed", () => {
    const back = { ...transfer, id: "back", chargedAmount: 700, date: "2026-06-18" };
    const txns = [...own, transfer, { ...back, paysSeriesId: undefined }].map((t) => ({
      ...t,
      categoryId: "cat-club",
      categoryType: "expense" as const,
    }));
    const row = rowOn(NOW, txns);
    expect(row.liveness).toMatchObject({ kind: "passed", lastChargeDate: "2026-05-10" });
    expect(row.paidAnotherWay).toMatchObject([{ transactionId: "transfer" }]);
  });
});
