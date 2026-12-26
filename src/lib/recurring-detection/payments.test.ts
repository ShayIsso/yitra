/**
 * Linking a transaction to the series charge it paid (#444): which rows are
 * offered, in what order, and what a link may be written for. All names and
 * figures invented.
 */
import { describe, it, expect, vi } from "vitest";
import { israelDayAtUtcMidnight, syncDayOf } from "@/lib/calendar";
import {
  linkSeriesPayment,
  paymentOffer,
  seriesView,
  type DetectionTransaction,
  type PersistedRecurringPattern,
  type SeriesPaymentStore,
} from "@/lib/recurring-detection";

const NOW = new Date("2026-06-19T09:00:00Z");

function series(id: string, merchant: string): PersistedRecurringPattern {
  return {
    id,
    merchant,
    displayName: null,
    expectedAmount: 700,
    cadence: "monthly",
    occurrenceDates: [],
    lastMatchedTxnId: "",
    patternFingerprint: id,
    nextExpectedDate: new Date("2026-01-01T00:00:00.000Z"),
    status: "active",
    confirmedAt: new Date("2026-01-01T00:00:00.000Z"),
  };
}

function row(
  description: string,
  date: string,
  amount: number,
  over: Partial<DetectionTransaction> = {},
): DetectionTransaction {
  return {
    id: `${description}@${date}`,
    description,
    date,
    chargedAmount: -amount,
    categoryId: "cat-shops",
    categoryType: "expense",
    ...over,
  };
}

const HOME = { categoryId: "cat-home" };
const club = series("series-club", "invented club");
const gym = series("series-gym", "invented gym");
const history = [
  row("invented club", "2026-04-10", 700, HOME),
  row("invented club", "2026-05-10", 700, HOME),
  row("invented gym", "2026-05-15", 150),
  row("invented gym", "2026-06-15", 150),
];
const transfer = row("transfer to a person", "2026-06-17", 700, HOME);

const offerOn = (now: Date, txns: DetectionTransaction[], of = club) =>
  paymentOffer(of, [of, gym], txns, seriesView(txns, israelDayAtUtcMidnight(now)));
const offered = (txns: DetectionTransaction[]) =>
  offerOn(NOW, [...history, ...txns])?.map((c) => c.id);

describe("paymentOffer", () => {
  it("marks the one with the last charge's category and amount as likely, and leads with it", () => {
    const shop = row("invented shop", "2026-06-18", 700);
    const candidates = offerOn(NOW, [...history, shop, transfer]);
    expect(candidates).toEqual([
      {
        id: transfer.id,
        description: "transfer to a person",
        date: "2026-06-17",
        settlesOn: "2026-06-10",
        amount: 700,
        uncategorized: false,
        likely: true,
      },
      {
        id: shop.id,
        description: "invented shop",
        date: "2026-06-18",
        settlesOn: "2026-06-10",
        amount: 700,
        uncategorized: false,
        likely: false,
      },
    ]);
  });

  it("orders the rest by category, then by how close the amount is, then newest first", () => {
    const near = row("near", "2026-06-02", 650);
    const far = row("far", "2026-06-03", 20);
    const sameCategory = row("same category", "2026-06-04", 300, HOME);
    const nearNewer = row("near newer", "2026-06-05", 750);
    expect(offered([far, near, nearNewer, sameCategory])).toEqual(
      [sameCategory, nearNewer, near, far].map((r) => r.id),
    );
  });

  it("offers only rows since the series' last charge, through today", () => {
    expect(
      offered([
        row("before the last charge", "2026-05-09", 700),
        row("listed ahead", "2026-06-25", 700),
      ]),
    ).toEqual([]);
  });

  it("offers no row that is another series' charge or already pays a series", () => {
    expect(offered([{ ...transfer, paysSeriesId: gym.id }])).toEqual([]);
  });

  it("offers no credit, reversed row or settlement lump", () => {
    const bounced = row("bounced", "2026-06-12", 700);
    const back = row("bounced", "2026-06-13", -700);
    const lump = row("card bill", "2026-06-10", 700, { reconciliationRole: "settlement_lump" });
    expect(offered([bounced, back, lump])).toEqual([]);
  });

  it("offers no money-out row categorized as income: spent never counts it", () => {
    expect(offered([{ ...transfer, categoryType: "income" }])).toEqual([]);
  });

  it("shows a row by the name the user gave it", () => {
    const named = { ...transfer, customDescription: "June fee" };
    const offer = offerOn(NOW, [...history, named]);
    expect(offer?.[0].description).toBe("June fee");
  });

  it("offers an uncategorized row and says so: its charge then awaits a category", () => {
    const bare = row("bare", "2026-06-16", 700, { categoryId: null, categoryType: null });
    const offer = offerOn(NOW, [...history, bare]);
    expect(offer).toMatchObject([{ id: bare.id, uncategorized: true, likely: false }]);
  });
});

describe("paymentOffer: whether a series is missing a charge", () => {
  const on = (day: string, txns: DetectionTransaction[], over = {}) => {
    const series = { ...club, ...over };
    return offerOn(new Date(`${day}T09:00:00Z`), txns, series);
  };

  it("offers from the cadence on, for a quiet series and for one with no charge at all", () => {
    expect(on("2026-06-07", history)).toBeNull();
    expect(on("2026-06-19", history)).toEqual([]);
    expect(on("2026-09-19", history)).toEqual([]);
    expect(on("2026-06-19", [])).toEqual([]);
  });

  it("offers nothing once a payment is linked, nor on a paused series", () => {
    expect(on("2026-06-19", [...history, { ...transfer, paysSeriesId: club.id }])).toBeNull();
    expect(on("2026-06-19", history, { status: "paused" })).toBeNull();
  });

  it("offers on the day home first calls a charge late: 11 March, after one of 10 February", () => {
    const february = [row("invented club", "2026-02-10", 700, HOME)];
    expect(on("2026-03-11", february)).toEqual([]);
    expect(on("2026-03-10", february)).toBeNull();
  });

  it("offers from the month a charge bounced in, since home calls it late there", () => {
    const own = row("invented club", "2026-05-31", 700, HOME);
    const bounced = row("invented club", "2026-06-05", 700, HOME);
    const back = { ...bounced, id: "back", date: "2026-06-06", chargedAmount: 700 };
    expect(on("2026-06-07", [own, bounced, back])).toEqual([]);
    expect(on("2026-06-07", [own])).toBeNull();
  });

  it("offers for a missing charge although the bank already lists the one after it", () => {
    const ahead = row("invented club", "2026-07-10", 700, HOME);
    expect(on("2026-06-19", [...history, ahead])).toEqual([]);
    expect(on("2026-06-19", [ahead])).toBeNull();
  });
});

describe("paymentOffer: the charge a payment would settle (#446)", () => {
  const settled = (
    lastCharge: string,
    paid: string,
    today: string,
    cadence: PersistedRecurringPattern["cadence"] = "monthly",
  ) => {
    const of = { ...club, cadence };
    const txns = [row("invented club", lastCharge, 700, HOME), { ...transfer, date: paid }];
    return offerOn(new Date(`${today}T09:00:00Z`), txns, of)?.map((c) => c.settlesOn);
  };

  it("is the due day it was paid after, or the first missing one when paid ahead of it", () => {
    expect(settled("2026-05-10", "2026-06-17", "2026-06-19")).toEqual(["2026-06-10"]);
    expect(settled("2026-05-01", "2026-05-31", "2026-06-02")).toEqual(["2026-06-01"]);
    expect(settled("2026-04-28", "2026-06-02", "2026-06-03")).toEqual(["2026-05-28"]);
  });

  it("is the latest due day by then for a series long quiet", () => {
    expect(settled("2026-02-10", "2026-06-17", "2026-06-19")).toEqual(["2026-06-10"]);
  });

  it("follows the calendar, months' ends included, at every cadence", () => {
    expect(settled("2026-01-31", "2026-03-03", "2026-03-04")).toEqual(["2026-02-28"]);
    expect(settled("2026-02-15", "2026-05-20", "2026-05-21", "quarterly")).toEqual(["2026-05-15"]);
    expect(settled("2025-05-15", "2026-05-20", "2026-05-21", "annual")).toEqual(["2026-05-15"]);
  });

  it("is a bounced charge's own day, off the schedule or not", () => {
    const quarterly = { ...club, cadence: "quarterly" as const };
    const bounced = row("invented club", "2026-06-12", 700, HOME);
    const back = { ...bounced, id: "back", date: "2026-06-15", chargedAmount: 700 };
    const offer = offerOn(NOW, [...history, bounced, back, transfer], quarterly);
    expect(offer).toMatchObject([{ id: transfer.id, settlesOn: "2026-06-12" }]);
  });

  it("counts from the day the last link settled, not the day it was paid", () => {
    const first = { ...transfer, paysSeriesId: club.id, settlesOn: "2026-06-10" };
    const second = row("second transfer", "2026-07-12", 700, HOME);
    const offer = offerOn(new Date("2026-07-13T09:00:00Z"), [...history, first, second]);
    expect(offer).toMatchObject([{ id: second.id, settlesOn: "2026-07-10" }]);
  });

  it("is the payment's own day for a series with no charge to count from", () => {
    const offer = offerOn(NOW, [transfer]);
    expect(offer).toMatchObject([{ settlesOn: "2026-06-17" }]);
  });
});

describe("linkSeriesPayment", () => {
  function store(over: Partial<SeriesPaymentStore> = {}) {
    return {
      getPersistedPatterns: async () => [club, gym],
      getTransactionsForDetection: async () => [...history, transfer],
      linkPayment: vi.fn(async () => true),
      ...over,
    };
  }
  const link = (s: SeriesPaymentStore, transactionId: string, seriesId = club.id) =>
    linkSeriesPayment(s, { seriesId, transactionId }, NOW, syncDayOf(NOW));

  it("links an offered row", async () => {
    const s = store();
    expect(await link(s, transfer.id)).toBe("linked");
    expect(s.linkPayment).toHaveBeenCalledWith({
      seriesId: club.id,
      transactionId: transfer.id,
      settlesOn: "2026-06-10",
    });
  });

  it("refuses a row it wouldn't offer, and an unknown series, writing nothing", async () => {
    const s = store();
    expect(await link(s, history[3].id)).toBe("not-a-candidate");
    expect(await link(s, transfer.id, "series-gone")).toBe("not-a-candidate");
    expect(s.linkPayment).not.toHaveBeenCalled();
  });

  it("refuses a second payment for a charge already paid another way", async () => {
    const paid = { ...transfer, paysSeriesId: club.id };
    const later = row("later", "2026-06-18", 55);
    const s = store({ getTransactionsForDetection: async () => [...history, paid, later] });
    expect(await link(s, later.id)).toBe("not-a-candidate");
    expect(s.linkPayment).not.toHaveBeenCalled();
  });

  it("says so when another link took the row first", async () => {
    expect(await link(store({ linkPayment: async () => false }), transfer.id)).toBe(
      "already-linked",
    );
  });
});
