/**
 * The one series-charge matcher (#381): which postings are a series' charges —
 * same merchant identity, unreversed in the view given, and within a factor of
 * 2.5 of the median of the previous up to 3 unreversed postings. All names and
 * figures invented.
 */
import { describe, it, expect } from "vitest";
import { syncDayOf } from "@/lib/calendar";
import {
  assessSeries,
  indexCharges,
  projectSeriesFrom,
  reversalCreditsAsOf,
  reversedAsOf,
  seriesCharges,
  seriesView,
  type DetectionTransaction,
  type PersistedRecurringPattern,
} from "@/lib/recurring-detection";

const STREAM = "invented stream";

function pattern(over: Partial<PersistedRecurringPattern> = {}): PersistedRecurringPattern {
  return {
    id: "series-stream",
    merchant: STREAM,
    displayName: null,
    expectedAmount: 40,
    cadence: "monthly",
    occurrenceDates: [],
    lastMatchedTxnId: "",
    patternFingerprint: `${STREAM}::monthly`,
    nextExpectedDate: new Date("2026-01-01T00:00:00.000Z"),
    status: "active",
    confirmedAt: new Date("2026-01-01T00:00:00.000Z"),
    ...over,
  };
}

/** Monthly debits on the 6th from January, one per amount, categorized as an expense. */
const monthly = (amounts: number[]): DetectionTransaction[] =>
  amounts.map((amount, i) => {
    const date = `2026-${String(i + 1).padStart(2, "0")}-06`;
    return {
      id: `stream@${date}`,
      description: STREAM,
      chargedAmount: -amount,
      date,
      categoryId: "cat-stream",
      categoryType: "expense",
    };
  });

const charged = (txns: DetectionTransaction[], reversed: ReadonlySet<string> = new Set()) =>
  seriesCharges(pattern(), indexCharges(txns), reversed).charges.map((t) => -t.chargedAmount);

const AFTER_ALL = new Date("2026-12-31T00:00:00.000Z");

describe("seriesCharges", () => {
  it("keeps a price that doubles: a ₪40 series at ₪80 still arrives and stays live", () => {
    const txns = monthly([40, 40, 40, 80, 80]);
    expect(charged(txns)).toEqual([40, 40, 40, 80, 80]);

    const { projections } = assessSeries(
      [pattern()],
      txns,
      new Date("2026-05-16T09:00:00Z"),
      syncDayOf(new Date("2026-05-16T09:00:00Z")),
    );
    expect(projections[0]).toMatchObject({ isLive: true });
    expect(projections[0].evidence?.lastObservedChargeDate.toISOString().slice(0, 10)).toBe(
      "2026-05-06",
    );
  });

  it("leaves out a ₪300 one-off at a ₪12 subscription's merchant, in the amount and price check too", () => {
    const txns = [
      ...monthly([12, 12, 12]),
      { ...monthly([300])[0], id: "one-off", date: "2026-03-20" },
    ];
    expect(charged(txns)).toEqual([12, 12, 12]);

    const { projections, alerts } = assessSeries(
      [pattern({ expectedAmount: 12 })],
      txns,
      new Date("2026-03-24T09:00:00Z"),
      syncDayOf(new Date("2026-03-24T09:00:00Z")),
    );
    expect(projections[0].evidence).toMatchObject({ observedAmount: 12 });
    expect(projections[0].evidence?.lastObservedChargeDate.toISOString().slice(0, 10)).toBe(
      "2026-03-06",
    );
    expect(alerts.priceChanges).toEqual([]);
  });

  it("leaves out a small row against a large series", () => {
    expect(charged(monthly([4000, 4000, 50, 4000]))).toEqual([4000, 4000, 4000]);
  });

  it("accepts the series' first posting, which has no reference", () => {
    expect(charged(monthly([300]))).toEqual([300]);
  });

  it("holds the band's edges: 0.4× and 2.5× of the reference are in, a step beyond is out", () => {
    expect(charged(monthly([100, 40]))).toEqual([100, 40]);
    expect(charged(monthly([100, 39.99]))).toEqual([100]);
    expect(charged(monthly([100, 250]))).toEqual([100, 250]);
    expect(charged(monthly([100, 250.01]))).toEqual([100]);
  });

  it("catches up with a price change beyond the band after two postings at the new price", () => {
    expect(charged(monthly([40, 40, 40, 120, 120, 120]))).toEqual([40, 40, 40, 120]);
  });

  it("takes the plain median of two previous postings: an outlier second posting rejects the third", () => {
    // Reference for the third posting: (12 + 300) / 2 = 156; for the fourth: median(12, 300, 12) = 12.
    expect(charged(monthly([12, 300, 12, 12]))).toEqual([12, 12]);
  });

  it("never counts a reversed posting, and leaves it out of the reference", () => {
    const txns = monthly([40, 200, 40]);
    expect(charged(txns, new Set([txns[1].id]))).toEqual([40, 40]);
  });

  it("never counts a credit as a charge", () => {
    const refund = { ...monthly([40])[0], id: "refund", chargedAmount: 40, date: "2026-02-08" };
    expect(charged([...monthly([40]), refund])).toEqual([40]);
  });

  it("holds both bounds to the agora, a midpoint reference included", () => {
    expect(charged(monthly([10.02, 25.05]))).toEqual([10.02, 25.05]);
    expect(charged(monthly([10.02, 25.06]))).toEqual([10.02]);
    expect(charged(monthly([10.05, 4.02]))).toEqual([10.05, 4.02]);
    expect(charged(monthly([10.05, 4.01]))).toEqual([10.05]);
    expect(charged(monthly([10.01, 10.04, 25.06]))).toEqual([10.01, 10.04, 25.06]);
    expect(charged(monthly([10.01, 10.04, 25.07]))).toEqual([10.01, 10.04]);
    expect(charged(monthly([10.02, 10.03, 4.01]))).toEqual([10.02, 10.03, 4.01]);
    expect(charged(monthly([10.02, 10.03, 4]))).toEqual([10.02, 10.03]);
  });

  it("reads same-day postings in id order, whatever order the read gave them", () => {
    const history = monthly([100, 100, 60]);
    const sameDay = (id: string, amount: number) => ({
      ...monthly([amount])[0],
      id,
      date: "2026-04-06",
    });
    const low = sameDay("posting-a", 40);
    const high = sameDay("posting-b", 160);
    expect(charged([...history, low, high])).toEqual([100, 100, 60, 40]);
    expect(charged([...history, high, low])).toEqual([100, 100, 60, 40]);
  });

  it("yields beside the charges the reversed postings that would have been charges, kept out of the reference", () => {
    const txns = monthly([4000, 4000, 1500, 4000, 2000]);
    const reversed = new Set([txns[2].id, txns[4].id]);
    const { charges, withReversed } = seriesCharges(pattern(), indexCharges(txns), reversed);
    expect(charges.map((t) => -t.chargedAmount)).toEqual([4000, 4000, 4000]);
    expect(withReversed.map((t) => -t.chargedAmount)).toEqual([4000, 4000, 4000, 2000]);
  });
});

describe("reversedAsOf", () => {
  const debit = monthly([40])[0];
  const credit = { ...debit, id: "credit", chargedAmount: 40, date: "2026-01-08" };

  it("pairs a debit with an expense credit in its category dated by the given day", () => {
    expect(reversedAsOf([debit, credit], "2026-01-08")).toEqual(new Set([debit.id]));
    expect(reversedAsOf([debit, credit], "2026-01-07")).toEqual(new Set());
  });

  it("names the credit that reversed each posting, on the same cut", () => {
    expect(reversalCreditsAsOf([debit, credit], "2026-01-08")).toEqual(
      new Map([[debit.id, credit.id]]),
    );
    expect(reversalCreditsAsOf([debit, credit], "2026-01-07")).toEqual(new Map());
  });

  it("pairs nothing without categories, as the old money-out read carried none", () => {
    const bare = (t: DetectionTransaction) => ({
      ...t,
      categoryId: undefined,
      categoryType: undefined,
    });
    expect(reversedAsOf([bare(debit), bare(credit)], "2026-12-31")).toEqual(new Set());
  });

  it("is the view liveness judges on", () => {
    const { projections } = assessSeries(
      [pattern()],
      [debit, credit],
      AFTER_ALL,
      syncDayOf(AFTER_ALL),
    );
    expect(projections[0]).toMatchObject({ isLive: false, evidence: null });
  });
});

describe("seriesView (#414)", () => {
  const txns = monthly([40, 40, 40, 40]);
  const credit = { ...txns[3], id: "credit", chargedAmount: 40, date: "2026-04-08" };
  const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
  const lastCharge = (built: string, through?: string) =>
    projectSeriesFrom(
      [pattern()],
      seriesView([...txns, credit], day(built)),
      syncDayOf(day(built)),
      through,
    )[0]
      .evidence?.lastObservedChargeDate.toISOString()
      .slice(0, 10);

  it("judges a series on the day it was built for: a credit dated after it reverses nothing yet", () => {
    expect(lastCharge("2026-04-07")).toBe("2026-04-06");
    expect(lastCharge("2026-04-08")).toBe("2026-03-06");
  });

  it("hands every reader the postings as of that day", () => {
    const view = seriesView([...txns, credit], day("2026-04-08"));
    const { charges, withReversed } = view.postings(pattern());
    expect(charges.map((t) => t.date)).toEqual(["2026-01-06", "2026-02-06", "2026-03-06"]);
    expect(withReversed.map((t) => t.date)).toEqual([
      "2026-01-06",
      "2026-02-06",
      "2026-03-06",
      "2026-04-06",
    ]);
  });

  it("reads liveness from the charges through the day given, silence still running to the sync", () => {
    const view = seriesView(txns, day("2026-05-07"));
    const [projection] = projectSeriesFrom(
      [pattern()],
      view,
      syncDayOf(day("2026-05-07")),
      "2026-02-28",
    );
    expect(projection.evidence?.lastObservedChargeDate.toISOString().slice(0, 10)).toBe(
      "2026-02-06",
    );
    expect(projection.evidence?.silenceDays).toBe(90);
    expect(projection.isLive).toBe(false);
  });
});

describe("a charge paid another way (#444)", () => {
  const SERIES = pattern().id;
  const NOW = new Date("2026-05-16T09:00:00Z");
  /** Charged on the 6th of January to April; May's was paid by a transfer the user linked. */
  const transfer = (over: Partial<DetectionTransaction> = {}): DetectionTransaction => ({
    id: "transfer",
    description: "bank transfer to someone",
    chargedAmount: -40,
    date: "2026-05-12",
    categoryId: "cat-stream",
    categoryType: "expense",
    paysSeriesId: SERIES,
    ...over,
  });
  const base = monthly([40, 40, 40, 40]);
  const assess = (txns: DetectionTransaction[], now = NOW) =>
    assessSeries([pattern()], txns, now, syncDayOf(now));
  const quiet = { priceChanges: [], missedPayments: [], dormant: [] };

  it("is the series' charge although neither its merchant nor its amount matches", () => {
    expect(charged([...base, transfer({ chargedAmount: -400 })])).toEqual([40, 40, 40, 40, 400]);
  });

  it("clears the missed payment and expects the next charge a cadence after it", () => {
    expect(assess(base).alerts.missedPayments).toHaveLength(1);
    const { projections, alerts } = assess([...base, transfer()]);
    expect(alerts).toMatchObject(quiet);
    expect(projections[0].evidence?.projectedDate.toISOString().slice(0, 10)).toBe("2026-06-11");
  });

  it("keeps the series alive past the silence its own charges would have died of", () => {
    const late = new Date("2026-06-15T09:00:00Z");
    expect(assess(base, late).projections[0].isLive).toBe(false);
    expect(assess([...base, transfer()], late).projections[0].isLive).toBe(true);
  });

  it("teaches the series no price: neither the expected charge nor an alert reads its amount", () => {
    const { projections, alerts } = assess([...base, transfer({ chargedAmount: -90 })]);
    expect(projections[0].evidence?.observedAmount).toBe(40);
    expect(alerts.priceChanges).toEqual([]);
  });

  it("leaves the reference to the series' own postings", () => {
    const june = { ...base[0], id: "stream@2026-06-06", date: "2026-06-06" };
    const paid = [transfer({ chargedAmount: -400 }), transfer({ id: "t2", chargedAmount: -400 })];
    expect(charged([...base, ...paid, june])).toEqual([40, 40, 40, 40, 400, 400, 40]);
  });

  it("is no charge once reversed", () => {
    expect(charged([...base, transfer()], new Set(["transfer"]))).toEqual([40, 40, 40, 40]);
  });

  it("belongs only to the series it pays, even under another series' own merchant", () => {
    const own = { ...monthly([40, 40, 40, 40, 40])[4], paysSeriesId: "another-series" };
    expect(charged([...base, own])).toEqual([40, 40, 40, 40]);
  });

  it("prices nothing even alone in the window: the stored expected amount stands", () => {
    const { projections, alerts } = assess([transfer({ chargedAmount: -90 })]);
    expect(projections[0].evidence?.observedAmount).toBe(40);
    expect(alerts.priceChanges).toEqual([]);
  });

  it("lets the series' own row, linked past a price jump, move the reference like any posting", () => {
    const jump = (month: number, linked: boolean): DetectionTransaction => ({
      ...base[0],
      id: `jump-${month}`,
      date: `2026-0${month}-06`,
      chargedAmount: -150,
      paysSeriesId: linked ? SERIES : undefined,
    });
    // ₪150 is beyond 2.5 × ₪40 until two of the last three postings are at it.
    expect(charged([...base, jump(5, false), jump(6, false), jump(7, false)])).toEqual([
      40, 40, 40, 40, 150,
    ]);
    expect(charged([...base, jump(5, true), jump(6, true), jump(7, false)])).toEqual([
      40, 40, 40, 40, 150, 150, 150,
    ]);
  });

  describe("read on the day it settles (#446)", () => {
    const settling = (settlesOn: string) => assess([...base, transfer({ settlesOn })]);

    it("expects the next charge a cadence after the due day, and still names the day it was paid", () => {
      const { evidence } = settling("2026-05-06").projections[0];
      const iso = (d?: Date | null) => d?.toISOString().slice(0, 10);
      expect(iso(evidence?.projectedDate)).toBe("2026-06-05");
      expect(iso(evidence?.lastChargeThroughToday)).toBe("2026-05-12");
      expect(iso(evidence?.lastObservedChargeDate)).toBe("2026-05-12");
      expect(evidence?.silenceDays).toBe(10);
    });

    it("names the latest day money moved as last charged, whichever cycle it settled", () => {
      const own = { ...base[0], id: "stream@2026-05-08", date: "2026-05-08" };
      const { evidence } = assess([...base, own, transfer({ settlesOn: "2026-05-06" })])
        .projections[0];
      expect(evidence?.lastChargeThroughToday?.toISOString().slice(0, 10)).toBe("2026-05-12");
      expect(evidence?.projectedDate.toISOString().slice(0, 10)).toBe("2026-06-07");
    });

    it("orders a payment made after the usual charge of the next cycle by the cycle it settles", () => {
      const june = { ...base[0], id: "stream@2026-06-06", date: "2026-06-06" };
      const paid = transfer({ date: "2026-06-10", settlesOn: "2026-05-06", chargedAmount: -90 });
      expect(charged([...base, june, paid])).toEqual([40, 40, 40, 40, 90, 40]);
    });
  });
});
