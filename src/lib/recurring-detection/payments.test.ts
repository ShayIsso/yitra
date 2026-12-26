/**
 * Linking a transaction to the series charge it paid (#444): which rows are
 * offered, in what order, and what a link may be written for. All names and
 * figures invented.
 */
import { describe, it, expect, vi } from "vitest";
import { syncDayOf } from "@/lib/calendar";
import {
  linkSeriesPayment,
  paymentCandidates,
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

const offered = (txns: DetectionTransaction[]) =>
  paymentCandidates(club, [club, gym], [...history, ...txns], NOW).map((c) => c.id);

describe("paymentCandidates", () => {
  it("marks the one with the last charge's category and amount as likely, and leads with it", () => {
    const shop = row("invented shop", "2026-06-18", 700);
    const candidates = paymentCandidates(club, [club, gym], [...history, shop, transfer], NOW);
    expect(candidates).toEqual([
      {
        id: transfer.id,
        description: "transfer to a person",
        date: "2026-06-17",
        amount: 700,
        likely: true,
      },
      { id: shop.id, description: "invented shop", date: "2026-06-18", amount: 700, likely: false },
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

  it("shows a row by the name the user gave it", () => {
    const named = { ...transfer, customDescription: "June fee" };
    const [first] = paymentCandidates(club, [club, gym], [...history, named], NOW);
    expect(first.description).toBe("June fee");
  });

  it("offers an uncategorized row: the category can come later", () => {
    const bare = row("bare", "2026-06-16", 700, { categoryId: null, categoryType: null });
    expect(offered([bare])).toEqual([bare.id]);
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
    expect(s.linkPayment).toHaveBeenCalledWith({ seriesId: club.id, transactionId: transfer.id });
  });

  it("refuses a row it wouldn't offer, and an unknown series, writing nothing", async () => {
    const s = store();
    expect(await link(s, history[3].id)).toBe("not-a-candidate");
    expect(await link(s, transfer.id, "series-gone")).toBe("not-a-candidate");
    expect(s.linkPayment).not.toHaveBeenCalled();
  });

  it("says so when another link took the row first", async () => {
    expect(await link(store({ linkPayment: async () => false }), transfer.id)).toBe(
      "already-linked",
    );
  });
});
