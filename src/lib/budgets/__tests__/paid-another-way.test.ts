/**
 * A recurring charge paid another way, through the due rule and the month
 * outlook together (#444, #446): what a link does to a month it was paid in,
 * settles a charge of, or both. All names and figures invented.
 */
import { describe, it, expect } from "vitest";
import { monthOutlook } from "@/lib/budgets";
import { recurringDueThisMonth } from "../recurring-due";
import { syncDayOf } from "@/lib/calendar";
import { debit, evidenceOf, series, type WorldRow } from "./recurring-world";

const club = series("Invented Club", "monthly", { expectedAmount: 700 });
const fees = (day: string) =>
  ["2026-04", "2026-05"].map((month) => debit("Invented Club", `${month}-${day}`, 700));
const transfer = (date: string, settlesOn: string, over: Partial<WorldRow> = {}) =>
  debit("Invented Transfer", date, 700, { paysSeriesId: club.id, settlesOn, ...over });
const uncategorized = { categoryId: null, categoryType: null };

/** June 2026 read on `today`, the data reaching `syncDay`. */
function june(rows: WorldRow[], today: string, syncDay = today) {
  const month = { year: 2026, month: 6 };
  const now = new Date(`${today}T09:00:00Z`);
  const oldestSync = new Date(`${syncDay}T06:00:00Z`);
  const evidence = evidenceOf(rows);
  const monthRows = rows.filter((r) => r.date.startsWith("2026-06"));
  const { charges, due } = recurringDueThisMonth({
    month,
    today,
    syncDay: syncDayOf(oldestSync),
    patterns: [club],
    transactions: evidence,
    rows: monthRows,
  });
  const outlook = monthOutlook({
    month,
    today,
    now,
    target: 5000,
    rows: monthRows,
    reversalEvidence: evidence,
    recurring: charges,
    history: [3, 4, 5].map((m) => ({ month: { year: 2026, month: m }, expenses: 3000 })),
    historyCompleteSince: "2025-01-01",
    lastSuccessfulSyncAt: oldestSync,
    freshestSuccessfulSyncAt: now,
    credentialCount: 1,
    sync: { running: false, banksDone: 0 },
  });
  if (outlook.state !== "active" || !outlook.projection) throw new Error("no projection");
  return { due: due.charges, end: outlook.projection.projected.at(-1)! };
}

describe("a charge paid another way, in the month's figures", () => {
  it("awaits a category, never late, when an uncategorized payment settles a charge that bounced", () => {
    const bounced = debit("Invented Club", "2026-06-10", 700);
    const back = debit("Invented Club", "2026-06-12", -700, { id: "back" });
    const paid = transfer("2026-06-17", "2026-06-10", uncategorized);
    const { due } = june([...fees("10"), bounced, back, paid], "2026-06-19");
    expect(due).toMatchObject([{ late: false, awaitingCategory: true, date: "2026-06-10" }]);
  });

  it("takes an uncategorized payment for last month's charge out of nothing: spent never held it", () => {
    const shop = debit("Invented Shop", "2026-06-05", 1900);
    const rows = [...fees("28").slice(0, 1), shop];
    const paid = transfer("2026-06-02", "2026-05-28", uncategorized);
    // 1900 over 19 days is 100 a day, 11 days to come, and June's own 700.
    expect(june([...rows, paid], "2026-06-19").end).toBeCloseTo(1900 + 1100 + 700, 2);
  });

  it("ends the month where it would have when a payment made ahead is reversed and charged again", () => {
    const shop = debit("Invented Shop", "2026-06-02", 60);
    const paid = transfer("2026-05-31", "2026-06-01");
    const back = debit("Invented Transfer", "2026-06-04", -700, { id: "back" });
    const again = debit("Invented Club", "2026-06-05", 700);
    const stands = june([...fees("01"), shop, paid], "2026-06-05", "2026-06-02");
    const redone = june([...fees("01"), shop, paid, back, again], "2026-06-05", "2026-06-02");
    expect(redone.end).toBeCloseTo(stands.end, 2);
  });
});
