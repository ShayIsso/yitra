import { describe, it, expect } from "vitest";
import { syncDayOf } from "@/lib/calendar";
import {
  assessSeries,
  type DetectionTransaction,
  type PersistedRecurringPattern,
} from "@/lib/recurring-detection";

function series(id: string, merchant: string, overrides: Partial<PersistedRecurringPattern> = {}) {
  return {
    id,
    merchant,
    displayName: null,
    expectedAmount: 100,
    cadence: "monthly",
    occurrenceDates: [],
    lastMatchedTxnId: "",
    patternFingerprint: `${merchant}::monthly`,
    nextExpectedDate: new Date("2026-01-01T00:00:00.000Z"),
    status: "active",
    confirmedAt: new Date("2026-01-01T00:00:00.000Z"),
    ...overrides,
  } satisfies PersistedRecurringPattern;
}

const charge = (merchant: string, date: string, amount = -100): DetectionTransaction => ({
  id: `t-${merchant}-${date}`,
  description: merchant,
  chargedAmount: amount,
  date,
});

const ids = (alerts: readonly { patternId: string }[]) => alerts.map((a) => a.patternId);

const gym = series("gym", "acme-gym");
const club = series("club", "acme-club");

describe("assessSeries", () => {
  // Gym last charged Oct 30 and club Oct 23: 37 and 44 days of silence on
  // Dec 6, 38 (missed) and 45 (dormant) on Dec 7.
  const winter = [charge("acme-gym", "2026-10-30"), charge("acme-club", "2026-10-23")];

  it("judges on the new Israel day at 00:30 on the winter offset, while UTC is still on the day before", () => {
    const { today, projections, alerts } = assessSeries(
      [gym, club],
      winter,
      new Date("2026-12-06T22:30:00Z"),
      syncDayOf(new Date("2026-12-06T22:30:00Z")),
    );
    expect(today.toISOString()).toBe("2026-12-07T00:00:00.000Z");
    expect(projections.map((p) => p.evidence?.silenceDays)).toEqual([38, 45]);
    expect(ids(alerts.missedPayments)).toEqual(["gym"]);
    expect(ids(alerts.dormant)).toEqual(["club"]);
  });

  it("judges on the new Israel day at 00:30 on the summer offset", () => {
    // Gym last charged May 31 and club May 24: 38 and 45 days of silence on Jul 8.
    const summer = [charge("acme-gym", "2026-05-31"), charge("acme-club", "2026-05-24")];
    const { today, alerts } = assessSeries(
      [gym, club],
      summer,
      new Date("2026-07-07T21:30:00Z"),
      syncDayOf(new Date("2026-07-07T21:30:00Z")),
    );
    expect(today.toISOString()).toBe("2026-07-08T00:00:00.000Z");
    expect(ids(alerts.missedPayments)).toEqual(["gym"]);
    expect(ids(alerts.dormant)).toEqual(["club"]);
  });

  it("is still the earlier day at 23:30 in Israel: the gym inside its grace, the club missed but not dormant", () => {
    const { today, projections, alerts } = assessSeries(
      [gym, club],
      winter,
      new Date("2026-12-06T21:30:00Z"),
      syncDayOf(new Date("2026-12-06T21:30:00Z")),
    );
    expect(today.toISOString()).toBe("2026-12-06T00:00:00.000Z");
    expect(projections.map((p) => p.evidence?.silenceDays)).toEqual([37, 44]);
    expect(ids(alerts.missedPayments)).toEqual(["club"]);
    expect(alerts.dormant).toEqual([]);
  });

  it("returns one projection per series in order, and all four alert lists", () => {
    const pricier = series("pricier", "acme-stream");
    const unconfirmed = series("new", "acme-news", { confirmedAt: null });
    const { projections, alerts } = assessSeries(
      [pricier, unconfirmed],
      [charge("acme-stream", "2026-12-01", -150), charge("acme-news", "2026-12-01")],
      new Date("2026-12-06T22:30:00Z"),
      syncDayOf(new Date("2026-12-06T22:30:00Z")),
    );
    expect(projections.map((p) => [p.patternId, p.isLive])).toEqual([
      ["pricier", true],
      ["new", true],
    ]);
    expect(ids(alerts.priceChanges)).toEqual(["pricier"]);
    expect(ids(alerts.newlyDetected)).toEqual(["new"]);
    expect(alerts.missedPayments).toEqual([]);
    expect(alerts.dormant).toEqual([]);
  });
});
