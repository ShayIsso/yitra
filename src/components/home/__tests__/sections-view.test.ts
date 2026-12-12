import { describe, it, expect } from "vitest";
import {
  accountBalanceView,
  accountDebitLine,
  attentionItems,
  balanceTone,
  budgetRing,
  budgetTileView,
  debitDayHint,
  goalFillPercent,
  merchantBarPercents,
  merchantsView,
  expectsOnboarding,
  moreChargesLabel,
  onboardingBalances,
  onboardingFacts,
  relativeDayLabel,
  savingsTargetView,
  upcomingGroups,
  isFutureDated,
  upcomingWhen,
  UPCOMING_SECTION_ID,
  UPCOMING_SHOWN,
  type UpcomingCharge,
} from "@/components/home/sections/view";
import type { AccountBalance } from "@/lib/analytics";
import type { BudgetPace, SavingsTargetStatus } from "@/lib/budgets";

function charge(overrides: Partial<UpcomingCharge> = {}): UpcomingCharge {
  return {
    id: "series-1",
    merchant: "invented-gym",
    displayName: null,
    amount: 120,
    cadence: "monthly",
    date: "2026-11-20",
    late: false,
    awaitingCategory: false,
    ...overrides,
  };
}

const group = (charges: UpcomingCharge[], total = 0) => ({ charges, total });
const NONE = group([]);

const NO_COUNTS = {
  uncategorized: 0,
  needsReview: 0,
  anomalies: 0,
  reviewQueue: 0,
  lateRecurring: 0,
};

describe("attentionItems", () => {
  it("lists only non-zero queues, in a fixed order, with their real counts", () => {
    const items = attentionItems({ ...NO_COUNTS, reviewQueue: 2, uncategorized: 14 });
    expect(items.map((i) => [i.key, i.count])).toEqual([
      ["uncategorized", 14],
      ["reviewQueue", 2],
    ]);
  });

  it("is empty when nothing waits", () => {
    expect(attentionItems(NO_COUNTS)).toEqual([]);
  });

  it("deep-links each queue to its filtered view", () => {
    const items = attentionItems({
      uncategorized: 1,
      needsReview: 1,
      anomalies: 1,
      reviewQueue: 1,
      lateRecurring: 1,
    });
    expect(Object.fromEntries(items.map((i) => [i.key, i.href]))).toEqual({
      uncategorized: "/transactions?uncategorized=true",
      needsReview: "/transactions?needsReview=true",
      anomalies: "/subscriptions",
      reviewQueue: "/reconciliation",
      lateRecurring: `#${UPCOMING_SECTION_ID}`,
    });
  });

  it("counts late recurring charges as something waiting, so the all-clear never shows", () => {
    const items = attentionItems({ ...NO_COUNTS, lateRecurring: 2 });
    expect(items).toMatchObject([
      { key: "lateRecurring", label: "חיובים קבועים באיחור", count: 2 },
    ]);
  });

  it("links late recurring charges by hash alone, so the month in the URL survives", () => {
    const [item] = attentionItems({ ...NO_COUNTS, lateRecurring: 1 });
    expect(item.href.startsWith("#")).toBe(true);
  });
});

describe("upcomingWhen", () => {
  const TODAY = "2026-11-12";

  it("takes the rule's late verdict as sent", () => {
    expect(upcomingWhen(charge({ date: "2026-11-11", late: true }), TODAY)).toEqual({
      kind: "late",
      date: "2026-11-11",
    });
  });

  it("says a posting awaiting a category is waiting for one, never late, whatever its date", () => {
    expect(upcomingWhen(charge({ date: "2026-11-02", awaitingCategory: true }), TODAY)).toEqual({
      kind: "awaiting-category",
    });
  });

  it("counts a charge expected today as due today", () => {
    expect(upcomingWhen(charge({ date: TODAY }), TODAY)).toEqual({ kind: "on", inDays: 0 });
  });

  it("counts whole calendar days ahead, across a month end", () => {
    expect(upcomingWhen(charge({ date: "2026-11-13" }), TODAY)).toEqual({ kind: "on", inDays: 1 });
    expect(upcomingWhen(charge({ date: "2026-12-03" }), "2026-11-28")).toEqual({
      kind: "on",
      inDays: 5,
    });
  });
});

describe("relativeDayLabel", () => {
  it("names today and tomorrow", () => {
    expect(relativeDayLabel(0)).toBe("היום");
    expect(relativeDayLabel(1)).toBe("מחר");
  });

  it("uses the Hebrew dual for two days", () => {
    expect(relativeDayLabel(2)).toBe("בעוד יומיים");
  });

  it("counts days up to a week ahead", () => {
    expect(relativeDayLabel(3)).toBe("בעוד 3 ימים");
    expect(relativeDayLabel(7)).toBe("בעוד 7 ימים");
  });

  it("leaves anything further to the date itself", () => {
    expect(relativeDayLabel(8)).toBeNull();
  });

  it("leaves a day already passed to the date itself", () => {
    expect(relativeDayLabel(-1)).toBeNull();
  });
});

describe("upcomingGroups", () => {
  const TODAY = "2026-11-12";
  const many = (prefix: string, n: number) =>
    Array.from({ length: n }, (_, i) => charge({ id: `${prefix}${i}` }));

  it("puts this month's group first, each with its whole count and the endpoint's subtotal", () => {
    const { groups, hidden } = upcomingGroups(
      {
        today: TODAY,
        thisMonth: group([charge({ id: "a", late: true }), charge({ id: "b" })], 240),
        later: group([charge({ id: "c", date: "2026-12-02" })], 120),
      },
      TODAY,
    );
    expect(groups.map((g) => [g.key, g.label, g.count, g.total])).toEqual([
      ["this-month", "עוד החודש", 2, 240],
      ["later", "בהמשך", 1, 120],
    ]);
    expect(groups[0].rows.map((r) => [r.id, r.when.kind])).toEqual([
      ["a", "late"],
      ["b", "on"],
    ]);
    expect(hidden).toBe(0);
  });

  it("leaves out a group with no charges, so with nothing due this month only later shows", () => {
    const { groups } = upcomingGroups(
      { today: TODAY, thisMonth: NONE, later: group([charge({ date: "2026-12-02" })], 120) },
      TODAY,
    );
    expect(groups.map((g) => g.key)).toEqual(["later"]);
  });

  it("has no groups when nothing is due or coming", () => {
    expect(upcomingGroups({ today: TODAY, thisMonth: NONE, later: NONE }, TODAY).groups).toEqual(
      [],
    );
  });

  it("caps the rows across both groups, this month first, and counts the rest for the more link", () => {
    const { groups, hidden } = upcomingGroups(
      { today: TODAY, thisMonth: group(many("due", 3), 360), later: group(many("later", 4), 480) },
      TODAY,
    );
    expect(groups.map((g) => [g.key, g.rows.length, g.count])).toEqual([
      ["this-month", 3, 3],
      ["later", UPCOMING_SHOWN - 3, 4],
    ]);
    expect(hidden).toBe(4 - (UPCOMING_SHOWN - 3));
  });

  it("leaves later a row when this month alone would fill the cap, so no heading stands rowless", () => {
    const { groups, hidden } = upcomingGroups(
      {
        today: TODAY,
        thisMonth: group(many("due", UPCOMING_SHOWN + 1), 720),
        later: group(many("later", 2), 240),
      },
      TODAY,
    );
    expect(groups.map((g) => [g.key, g.rows.length, g.count, g.total])).toEqual([
      ["this-month", UPCOMING_SHOWN - 1, UPCOMING_SHOWN + 1, 720],
      ["later", 1, 2, 240],
    ]);
    expect(hidden).toBe(3);
  });

  describe("day labels (#376)", () => {
    const labels = (forecastDay: string, screenDay: string, charges: UpcomingCharge[]) =>
      upcomingGroups(
        { today: forecastDay, thisMonth: group(charges), later: NONE },
        screenDay,
      ).groups[0].rows.map((row) => [
        row.id,
        row.when.kind === "on" ? relativeDayLabel(row.when.inDays) : row.when.kind,
      ]);

    it("names today and tomorrow from the day the forecast was judged on while the screen shows that day, a late charge never either", () => {
      expect(
        labels("2026-11-20", "2026-11-20", [
          charge({ id: "late", date: "2026-11-19", late: true }),
          charge({ id: "due-today", date: "2026-11-20" }),
          charge({ id: "due-tomorrow", date: "2026-11-21" }),
        ]),
      ).toEqual([
        ["late", "late"],
        ["due-today", "היום"],
        ["due-tomorrow", "מחר"],
      ]);
    });

    it("gives plain dates once the screen's day has moved past the forecast's, and keeps a late charge late", () => {
      expect(
        labels("2026-12-06", "2026-12-07", [
          charge({ id: "late", date: "2026-12-05", late: true }),
          charge({ id: "due-judged-day", date: "2026-12-06" }),
          charge({ id: "due-screen-day", date: "2026-12-07" }),
        ]),
      ).toEqual([
        ["late", "late"],
        ["due-judged-day", "date"],
        ["due-screen-day", "date"],
      ]);
    });

    it("keeps a posting awaiting its category as the rule's verdict on a stale list, not a day", () => {
      expect(
        labels("2026-12-06", "2026-12-07", [
          charge({ id: "awaiting", date: "2026-12-02", awaitingCategory: true }),
        ]),
      ).toEqual([["awaiting", "awaiting-category"]]);
    });
  });

  it("gives this month the whole cap when nothing comes later", () => {
    const { groups, hidden } = upcomingGroups(
      { today: TODAY, thisMonth: group(many("due", UPCOMING_SHOWN + 2), 840), later: NONE },
      TODAY,
    );
    expect(groups.map((g) => [g.key, g.rows.length])).toEqual([["this-month", UPCOMING_SHOWN]]);
    expect(hidden).toBe(2);
  });
});

describe("balanceTone", () => {
  it("is neutral for zero and positive balances and negative below zero", () => {
    expect(balanceTone(0)).toEqual({ tone: "neutral", balance: 0 });
    expect(balanceTone(1520.4)).toEqual({ tone: "neutral", balance: 1520.4 });
    expect(balanceTone(-0.5)).toEqual({ tone: "negative", balance: -0.5 });
  });

  it("is unknown when the bank reported no balance", () => {
    expect(balanceTone(null)).toEqual({ tone: "unknown" });
  });
});

describe("debitDayHint", () => {
  it("reads an ISO date as an unpadded day.month", () => {
    expect(debitDayHint("2026-08-09")).toBe("9.8");
    expect(debitDayHint("2026-12-15")).toBe("15.12");
  });
});

describe("account figure and line (#419)", () => {
  const card = (overrides: Partial<AccountBalance> = {}): AccountBalance => ({
    id: "c1",
    accountNumber: "1111",
    balance: -1500,
    bankType: "max",
    displayName: "כרטיס לדוגמה",
    nextDebitDate: "2026-12-16",
    ...overrides,
  });
  const bank = (balance: number | null): AccountBalance => ({
    id: "b1",
    accountNumber: "2222",
    balance,
    bankType: "discount",
    displayName: "עו״ש לדוגמה",
  });
  const charged = { date: "2026-12-06", amount: 1500 };

  it("shows a card's upcoming bill as a plain amount with its debit day, never overdrawn", () => {
    expect(accountBalanceView(card())).toEqual({ tone: "bill", balance: 1500 });
    expect(accountDebitLine(card())).toBe("חיוב קרוב 16.12");
  });

  it("keeps a passed, unsynced bill as the card's figure with the charged line", () => {
    const passed = card({ balance: 0, nextDebitDate: null, chargedDebit: charged });
    expect(accountBalanceView(passed)).toEqual({ tone: "bill-charged", balance: 1500 });
    expect(accountDebitLine(passed)).toBe("חויב ב-6.12, עוד לא סונכרן");
  });

  it("shows the charged bill rather than the next one when both exist", () => {
    const both = card({ chargedDebit: charged });
    expect(accountBalanceView(both)).toEqual({ tone: "bill-charged", balance: 1500 });
    expect(accountDebitLine(both)).toBe("חויב ב-6.12, עוד לא סונכרן");
  });

  it("shows an empty card as zero with no line", () => {
    const empty = card({ balance: 0, nextDebitDate: null });
    expect(accountBalanceView(empty)).toEqual({ tone: "bill", balance: 0 });
    expect(accountDebitLine(empty)).toBeNull();
  });

  it("leaves a bank account as it was: negative flagged, no debit line", () => {
    expect(accountBalanceView(bank(-400))).toEqual({ tone: "negative", balance: -400 });
    expect(accountBalanceView(bank(8300))).toEqual({ tone: "neutral", balance: 8300 });
    expect(accountBalanceView(bank(null))).toEqual({ tone: "unknown" });
    expect(accountDebitLine(bank(-400))).toBeNull();
  });
});

describe("budgetRing", () => {
  it("fills by the spent fraction, clamped to a full ring", () => {
    expect(budgetRing({ spentFraction: 0.42, verdict: "on-pace" })).toMatchObject({
      fill: 0.42,
      percent: 42,
    });
    expect(budgetRing({ spentFraction: 1.35, verdict: "over" })).toMatchObject({
      fill: 1,
      percent: 135,
    });
  });

  it("has no percentage when a zero limit meets spend", () => {
    expect(budgetRing({ spentFraction: Infinity, verdict: "over" })).toMatchObject({
      fill: 1,
      percent: null,
    });
  });

  it("calls for attention only when at risk or over", () => {
    expect(budgetRing({ spentFraction: 0.9, verdict: "at-risk" }).attention).toBe(true);
    expect(budgetRing({ spentFraction: 1, verdict: "over" }).attention).toBe(true);
    expect(budgetRing({ spentFraction: 0.5, verdict: "on-pace" }).attention).toBe(false);
    expect(budgetRing({ spentFraction: 0.1, verdict: "comfortably-under" }).attention).toBe(false);
  });
});

describe("budgetTileView", () => {
  // All figures invented. The 5th of a month; nothing of it synced yet.
  const NOT_SYNCED = "עוד לא סונכרנו תנועות מדצמבר";
  const pace = (over: Partial<BudgetPace> = {}): BudgetPace => ({
    limit: 2000,
    spent: 0,
    spentFraction: 0,
    elapsedFraction: 0.16,
    verdict: "on-pace",
    ...over,
  });

  it("is the ring, spent of limit and verdict while synced, ₪0 month included", () => {
    const synced = pace();
    expect(budgetTileView(synced, null)).toEqual({
      kind: "pace",
      ring: budgetRing(synced),
      spent: 0,
      limit: 2000,
      verdict: "on-pace",
    });
  });

  it("lists the limit with the not-synced line and no verdict or percent while unsynced", () => {
    expect(budgetTileView(pace(), NOT_SYNCED)).toEqual({
      kind: "unsynced",
      limit: 2000,
      text: NOT_SYNCED,
    });
  });

  it("hides spend a bank listed ahead too: the flag decides, not the figures", () => {
    const ahead = pace({ spent: 1650, spentFraction: 0.825, verdict: "at-risk" });
    expect(budgetTileView(ahead, NOT_SYNCED)).toEqual({
      kind: "unsynced",
      limit: 2000,
      text: NOT_SYNCED,
    });
  });

  it("draws the same figures the day a sync brings the month's rows", () => {
    const synced = pace({ spent: 400, spentFraction: 0.2 });
    expect(budgetTileView(synced, null)).toMatchObject({
      kind: "pace",
      ring: { fill: 0.2, percent: 20, attention: false },
      spent: 400,
    });
  });
});

describe("savingsTargetView", () => {
  const NOT_SYNCED = "עוד לא סונכרנו תנועות מדצמבר";
  const status = {
    target: 5000,
    netSavings: 0,
    monthClosed: false,
    verdict: null,
  } satisfies SavingsTargetStatus;

  it("is net savings of the target and the verdict while synced", () => {
    expect(savingsTargetView(status, null)).toEqual({
      kind: "result",
      netSavings: 0,
      target: 5000,
      verdict: null,
    });
  });

  it("is the target alone with the not-synced line while unsynced", () => {
    expect(savingsTargetView({ ...status, netSavings: -250 }, NOT_SYNCED)).toEqual({
      kind: "unsynced",
      target: 5000,
      text: NOT_SYNCED,
    });
  });
});

describe("goalFillPercent", () => {
  it("is the capped fill as a percentage, never past 100 or below 0", () => {
    expect(goalFillPercent(2500, 10000)).toBe(25);
    expect(goalFillPercent(12000, 10000)).toBe(100);
    expect(goalFillPercent(-50, 10000)).toBe(0);
  });

  it("is 0 for a zero target", () => {
    expect(goalFillPercent(100, 0)).toBe(0);
  });
});

describe("merchantBarPercents", () => {
  it("draws each bar relative to the largest figure in the list", () => {
    expect(
      merchantBarPercents([
        { merchant: "a", amount: 400 },
        { merchant: "b", amount: 100 },
      ]),
    ).toEqual([100, 25]);
  });

  it("finds the largest even when the list is not sorted", () => {
    expect(
      merchantBarPercents([
        { merchant: "a", amount: 50 },
        { merchant: "b", amount: 200 },
      ]),
    ).toEqual([25, 100]);
  });

  it("is empty for an empty list", () => {
    expect(merchantBarPercents([])).toEqual([]);
  });
});

describe("merchantsView", () => {
  // All figures invented. The 5th of December; nothing of it synced yet.
  const NOT_SYNCED = "עוד לא סונכרנו תנועות מדצמבר";
  const SYNCED = { kind: "show", notSynced: null } as const;
  const UNSYNCED = { kind: "show", notSynced: NOT_SYNCED } as const;
  const merchants = [{ merchant: "חשמל לדוגמה", amount: 250 }];

  it("waits as the skeleton while the sync fact is unknown or the read hasn't answered", () => {
    expect(merchantsView({ kind: "wait" }, [])).toEqual({ kind: "wait" });
    expect(merchantsView(SYNCED, null)).toEqual({ kind: "wait" });
    expect(merchantsView(UNSYNCED, null)).toEqual({ kind: "wait" });
  });

  it("is the ranked list while synced", () => {
    expect(merchantsView(SYNCED, merchants)).toEqual({ kind: "list", merchants });
  });

  it("keeps a synced month with no spend as the empty list, so its empty state shows", () => {
    expect(merchantsView(SYNCED, [])).toEqual({ kind: "list", merchants: [] });
  });

  it("is the not-synced line in place of the list and the empty state while unsynced", () => {
    expect(merchantsView(UNSYNCED, [])).toEqual({ kind: "unsynced", text: NOT_SYNCED });
  });

  it("hides spend a bank listed ahead too: the flag decides, not the figures", () => {
    expect(merchantsView(UNSYNCED, merchants)).toEqual({ kind: "unsynced", text: NOT_SYNCED });
  });
});

describe("onboardingFacts", () => {
  const success = [{ status: "success" as const }];
  const failed = [{ status: "error" as const }];

  it("is unknown until the attention counts are known", () => {
    expect(onboardingFacts(null, [], success)).toBeNull();
  });

  it("counts a successful run as the first sync done", () => {
    expect(onboardingFacts({ ...NO_COUNTS, uncategorized: 3 }, null, success)).toEqual({
      hasCredential: true,
      hasSuccessfulSync: true,
      uncategorizedCount: 3,
    });
  });

  it("counts stored balances as the first sync done when the latest run failed", () => {
    expect(onboardingFacts(NO_COUNTS, [{}], failed)?.hasSuccessfulSync).toBe(true);
  });

  it("is unknown when no run succeeded and the balances are not known yet", () => {
    expect(onboardingFacts(NO_COUNTS, null, failed)).toBeNull();
  });

  it("still shows the setup steps when the balances read failed (passed as [])", () => {
    expect(onboardingFacts(NO_COUNTS, [], failed)).toEqual({
      hasCredential: true,
      hasSuccessfulSync: false,
      uncategorizedCount: 0,
    });
  });

  it("reports no first sync when no run succeeded and nothing was stored", () => {
    expect(onboardingFacts(NO_COUNTS, [], failed)?.hasSuccessfulSync).toBe(false);
  });
});

describe("moreChargesLabel", () => {
  it("is singular for one hidden charge and counts the rest", () => {
    expect(moreChargesLabel(1)).toBe("עוד חיוב אחד");
    expect(moreChargesLabel(3)).toBe("עוד 3 חיובים");
  });
});

describe("onboardingBalances", () => {
  it("passes an answer through", () => {
    expect(onboardingBalances([{}], false)).toEqual([{}]);
  });

  it("reads a failed read as known-empty, so the setup facts can still be judged", () => {
    expect(onboardingBalances(null, true)).toEqual([]);
  });

  it("is unknown while the read is pending", () => {
    expect(onboardingBalances(null, false)).toBeNull();
  });
});

describe("expectsOnboarding", () => {
  it("expects the setup card when runs are known and none succeeded", () => {
    expect(expectsOnboarding([{ status: "error" }, { status: "otp_skipped" }])).toBe(true);
  });

  it("does not once any run succeeded", () => {
    expect(expectsOnboarding([{ status: "error" }, { status: "success" }])).toBe(false);
  });

  it("does not when the runs are unknown (a failed read hands [])", () => {
    expect(expectsOnboarding([])).toBe(false);
  });
});

describe("home wording (#422)", () => {
  const TODAY = "2026-12-14";

  describe("a late charge keeps its expected date", () => {
    it("carries the date the due rule returned, not today's", () => {
      expect(upcomingWhen(charge({ date: "2026-12-04", late: true }), TODAY)).toEqual({
        kind: "late",
        date: "2026-12-04",
      });
    });

    it("keeps it on the row of the group", () => {
      const { groups } = upcomingGroups(
        {
          today: TODAY,
          thisMonth: group([charge({ id: "a", date: "2026-12-04", late: true })], 100),
          later: NONE,
        },
        TODAY,
      );
      expect(groups[0].rows[0].when).toEqual({ kind: "late", date: "2026-12-04" });
    });
  });

  describe("attention labels count one in the singular", () => {
    const one = {
      uncategorized: 1,
      needsReview: 1,
      anomalies: 1,
      reviewQueue: 1,
      lateRecurring: 1,
    };
    const labelsOf = (counts: typeof one) =>
      Object.fromEntries(attentionItems(counts).map((i) => [i.key, i.label]));

    it("words a single item of every queue in the singular", () => {
      expect(labelsOf(one)).toEqual({
        uncategorized: "תנועה אחת בלי קטגוריה",
        needsReview: "הצעת סיווג אחת לאישור",
        lateRecurring: "חיוב קבוע אחד באיחור",
        anomalies: "חריגה אחת במנויים",
        reviewQueue: "התאמה אחת לבדיקה",
      });
    });

    it("keeps the plural from two up, with the count unchanged", () => {
      const items = attentionItems({
        uncategorized: 2,
        needsReview: 5,
        anomalies: 2,
        reviewQueue: 4,
        lateRecurring: 2,
      });
      expect(items.map((i) => [i.label, i.count])).toEqual([
        ["תנועות בלי קטגוריה", 2],
        ["הצעות סיווג לאישור", 5],
        ["חיובים קבועים באיחור", 2],
        ["חריגות במנויים", 2],
        ["התאמות לבדיקה", 4],
      ]);
    });
  });

  describe("isFutureDated", () => {
    it("marks only a row dated after the home calendar day", () => {
      expect(isFutureDated("2026-12-18", TODAY)).toBe(true);
      expect(isFutureDated("2026-12-14", TODAY)).toBe(false);
      expect(isFutureDated("2026-12-05", TODAY)).toBe(false);
    });

    it("compares the calendar day of a timestamped date", () => {
      expect(isFutureDated("2026-12-14T00:00:00.000Z", TODAY)).toBe(false);
      expect(isFutureDated("2026-12-18T00:00:00.000Z", TODAY)).toBe(true);
    });

    it("compares across a month and year end", () => {
      expect(isFutureDated("2027-01-04", "2026-12-28")).toBe(true);
    });
  });

  describe("the upcoming group's month", () => {
    const forecast = {
      today: TODAY,
      thisMonth: group([charge({ id: "a", date: "2026-12-22" })], 100),
      later: group([charge({ id: "b", date: "2027-01-04" })], 50),
    };
    const labels = (month?: { year: number; month: number }) =>
      upcomingGroups(forecast, TODAY, month).groups.map((g) => g.label);

    it("stays 'עוד החודש' on the running month", () => {
      expect(labels({ year: 2026, month: 12 })).toEqual(["עוד החודש", "בהמשך"]);
      expect(labels()).toEqual(["עוד החודש", "בהמשך"]);
    });

    it("names the group's own month, not the selected one, when another is selected", () => {
      expect(labels({ year: 2026, month: 11 })).toEqual(["עוד בדצמבר", "בהמשך"]);
      expect(labels({ year: 2025, month: 12 })).toEqual(["עוד בדצמבר", "בהמשך"]);
    });

    it("names the month the forecast was judged in, not the screen's day", () => {
      const lastDay = { ...forecast, today: "2026-11-30" };
      const [first] = upcomingGroups(lastDay, "2026-12-04", { year: 2026, month: 12 }).groups;
      expect(first.label).toBe("עוד בנובמבר");
    });

    it("leaves the group's rows, count and total as they are", () => {
      const running = upcomingGroups(forecast, TODAY, { year: 2026, month: 12 });
      const closed = upcomingGroups(forecast, TODAY, { year: 2026, month: 11 });
      const content = (groups: typeof running.groups) =>
        groups.map((g) => [g.key, g.count, g.total, g.rows]);
      expect(content(closed.groups)).toEqual(content(running.groups));
      expect(closed.hidden).toBe(running.hidden);
    });
  });
});
