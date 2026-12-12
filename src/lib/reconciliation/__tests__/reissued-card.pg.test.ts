import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from "vitest";
import { sql, eq, inArray } from "drizzle-orm";
import * as schema from "@/db/schema";
import { runPostImportPipeline } from "@/lib/sync/post-import";
import type { AiStepDeps } from "@/lib/sync/ai-step";
import {
  computeSpendingByCategory,
  getMonthTransactions,
  getMonthlySummary,
  getRollupCategories,
  getTopMerchants,
  getTransactionDetailsBetween,
  toTransactionWithCategory,
} from "@/lib/analytics";
import { buildHomeTrends, homeTrendRange } from "@/lib/reports";
import { readDetectionEvidence } from "@/lib/recurring-detection/store";
import { approveGroup, rejectGroup } from "../inbox-ops";
import { drizzleInboxStore, getPendingInboxRows } from "../inbox-store";
import { drizzleReconciliationStore } from "../store";

/**
 * The ticket's invented example end to end through the Drizzle stores: a sync
 * queues the pair, the inbox confirms or rejects it, and every reader of the
 * month is read back from Postgres. Skipped unless `YITRA_PG_TEST_URL` names a
 * migrated throwaway database whose name starts with `yitra_wt` or `yitra_it`;
 * it deletes every bank credential (and so every transaction).
 */
const url = process.env.YITRA_PG_TEST_URL;
const isThrowaway = !!url && /^\/yitra_(wt|it)/.test(new URL(url).pathname);

vi.mock("@/db", async () => {
  const { drizzle } = await import("drizzle-orm/postgres-js");
  const { default: postgres } = await import("postgres");
  const s = await import("@/db/schema");
  const client = postgres(process.env.YITRA_PG_TEST_URL ?? "postgres://unused@localhost/none", {
    max: 2,
  });
  return { db: drizzle(client, { schema: s }), client };
});

const TODAY = "2026-12-04";
const NOVEMBER = { year: 2026, month: 11 };
const SYNTHETIC_CATEGORIES = ["העברה פנימית", "ריהוט לדוגמה"];

async function sync() {
  for await (const event of runPostImportPipeline({
    reconciliationStore: drizzleReconciliationStore,
    runRecurring: async () => {},
    runAiStep: async function* () {},
    ai: {} as AiStepDeps,
    importSummary: { total: 0, byBank: {} },
  })) {
    void event;
  }
}

describe.skipIf(!isThrowaway)("a re-issued card pair on Postgres", () => {
  let db: Awaited<typeof import("@/db")>["db"];
  let furnitureId: string;
  let transferId: string;
  let oldAccount: string;
  let newAccount: string;

  const installment = (
    bankAccountId: string,
    installmentNumber: number,
    date: string,
    amount = "-88.00",
  ) => ({
    bankAccountId,
    date,
    processedDate: date,
    description: "ספה לדוגמה",
    originalAmount: amount,
    originalCurrency: "ILS",
    chargedAmount: amount,
    type: "installments" as const,
    installmentNumber,
    installmentTotal: 10,
    status: "completed" as const,
    categoryId: furnitureId,
    categorySource: "ai" as const,
  });

  async function insert(row: ReturnType<typeof installment>): Promise<string> {
    const [{ id }] = await db
      .insert(schema.transactions)
      .values(row)
      .returning({ id: schema.transactions.id });
    return id;
  }

  async function novemberFigures() {
    const summary = await getMonthlySummary(NOVEMBER.year, NOVEMBER.month);
    const spending = computeSpendingByCategory(
      await getMonthTransactions(NOVEMBER.year, NOVEMBER.month),
    );
    const [merchant] = await getTopMerchants(NOVEMBER.year, NOVEMBER.month, TODAY);
    const { from, to } = homeTrendRange(NOVEMBER, TODAY);
    const rows = await getTransactionDetailsBetween(from, to);
    const trends = buildHomeTrends({
      month: NOVEMBER,
      today: TODAY,
      syncDay: { israelDay: TODAY },
      rows: rows.map((r) => ({ ...toTransactionWithCategory(r), date: r.date })),
      categories: await getRollupCategories(),
      historyStarts: [],
    });
    const bar = trends.months.find((m) => m.year === NOVEMBER.year && m.month === NOVEMBER.month);
    const evidence = await readDetectionEvidence(db, "2026-01-01");
    return {
      expenses: summary.expenses,
      category: spending.find((c) => c.categoryId === furnitureId)?.amount ?? 0,
      merchant: merchant?.amount ?? 0,
      chartBar: bar?.expenses,
      recurringEvidence: evidence.filter((e) => e.description === "ספה לדוגמה").length,
    };
  }

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(`${TODAY}T10:00:00Z`));
    ({ db } = await import("@/db"));
    await db.execute(sql`delete from bank_credentials`);
    await db.delete(schema.categories).where(inArray(schema.categories.name, SYNTHETIC_CATEGORIES));
    [{ id: transferId }] = await db
      .insert(schema.categories)
      .values({ name: "העברה פנימית", type: "transfer", icon: "x", color: "#000000" })
      .returning({ id: schema.categories.id });
    [{ id: furnitureId }] = await db
      .insert(schema.categories)
      .values({ name: "ריהוט לדוגמה", type: "expense", icon: "x", color: "#000000" })
      .returning({ id: schema.categories.id });
    const [credential] = await db
      .insert(schema.bankCredentials)
      .values({
        bankType: "max",
        displayName: "synthetic",
        encryptedCredentials: Buffer.from("x"),
        iv: Buffer.from("x"),
        authTag: Buffer.from("x"),
      })
      .returning({ id: schema.bankCredentials.id });
    // The replacement card's account is stored first: which card is newer is
    // read from the data, never from insertion order.
    [{ id: newAccount }, { id: oldAccount }] = await db
      .insert(schema.bankAccounts)
      .values([
        { credentialId: credential.id, accountNumber: "0002" },
        { credentialId: credential.id, accountNumber: "0001" },
      ])
      .returning({ id: schema.bankAccounts.id });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  afterAll(async () => {
    if (!isThrowaway) return;
    const { db: d, client } = (await import("@/db")) as unknown as {
      db: typeof db;
      client: { end(): Promise<void> };
    };
    await d.execute(sql`delete from bank_credentials`);
    await d.delete(schema.categories).where(inArray(schema.categories.name, SYNTHETIC_CATEGORIES));
    await client.end();
  });

  /** Installments 1–2 on the old card, then installment 3 listed on both. */
  async function seedThePair() {
    await insert(installment(oldAccount, 1, "2026-09-18"));
    await insert(installment(oldAccount, 2, "2026-10-18"));
    const oldRow = await insert(installment(oldAccount, 3, "2026-11-18"));
    const newRow = await insert(installment(newAccount, 3, "2026-11-18"));
    return { oldRow, newRow };
  }

  const categoryOf = async (id: string) =>
    (
      await db
        .select({ categoryId: schema.transactions.categoryId })
        .from(schema.transactions)
        .where(eq(schema.transactions.id, id))
    )[0].categoryId;

  it("counts the ₪88 twice before confirming and once after, in every reader", async () => {
    const { oldRow, newRow } = await seedThePair();
    await sync();

    const queued = await getPendingInboxRows();
    expect(
      queued
        .map((r) => ({ id: r.id, account: r.accountNumber, kept: r.reissuedCardKept }))
        .sort((a, b) => a.account.localeCompare(b.account)),
    ).toEqual([
      { id: oldRow, account: "0001", kept: false },
      { id: newRow, account: "0002", kept: true },
    ]);
    expect(await novemberFigures()).toEqual({
      expenses: 176,
      category: 176,
      merchant: 176,
      chartBar: 176,
      recurringEvidence: 4,
    });

    expect(await approveGroup(queued[0].reconciliationGroupId, drizzleInboxStore)).toEqual({});

    expect(await categoryOf(oldRow)).toBe(transferId);
    expect(await categoryOf(newRow)).toBe(furnitureId);
    expect(await novemberFigures()).toEqual({
      expenses: 88,
      category: 88,
      merchant: 88,
      chartBar: 88,
      recurringEvidence: 3,
    });
    expect(await getPendingInboxRows()).toEqual([]);
  });

  it("keeps the old card's row when the old card goes on receiving the plan", async () => {
    const { oldRow, newRow } = await seedThePair();
    await insert(installment(oldAccount, 4, "2026-12-01"));
    await sync();

    const [row] = await getPendingInboxRows();
    await approveGroup(row.reconciliationGroupId, drizzleInboxStore);

    expect(await categoryOf(oldRow)).toBe(furnitureId);
    expect(await categoryOf(newRow)).toBe(transferId);
  });

  it("is not misled by another plan at the same merchant and term with a different amount", async () => {
    const { oldRow, newRow } = await seedThePair();
    await insert(installment(oldAccount, 4, "2026-12-01", "-120.00"));
    await sync();

    const [row] = await getPendingInboxRows();
    await approveGroup(row.reconciliationGroupId, drizzleInboxStore);

    expect(await categoryOf(newRow)).toBe(furnitureId);
    expect(await categoryOf(oldRow)).toBe(transferId);
  });

  it("does not read a higher installment dated earlier, another plan further along, as this plan continuing", async () => {
    const { oldRow, newRow } = await seedThePair();
    await insert(installment(oldAccount, 5, "2026-10-01"));
    await sync();

    const [row] = await getPendingInboxRows();
    await approveGroup(row.reconciliationGroupId, drizzleInboxStore);

    expect(await categoryOf(newRow)).toBe(furnitureId);
    expect(await categoryOf(oldRow)).toBe(transferId);
  });

  it("reads a later identical row on the old card as this plan continuing there, since identical plans cannot be told apart", async () => {
    const { oldRow, newRow } = await seedThePair();
    await insert(installment(oldAccount, 5, "2026-12-01"));
    await sync();

    const [row] = await getPendingInboxRows();
    await approveGroup(row.reconciliationGroupId, drizzleInboxStore);

    expect(await categoryOf(oldRow)).toBe(furnitureId);
    expect(await categoryOf(newRow)).toBe(transferId);
  });

  it("keeps both rows counting after a reject, and never offers the pair again", async () => {
    const { oldRow, newRow } = await seedThePair();
    await sync();

    const [row] = await getPendingInboxRows();
    expect(await rejectGroup(row.reconciliationGroupId, drizzleInboxStore)).toEqual({});

    expect(await categoryOf(oldRow)).toBe(furnitureId);
    expect(await categoryOf(newRow)).toBe(furnitureId);
    expect((await novemberFigures()).expenses).toBe(176);
    const rejections = await db.select().from(schema.reconciliationRejections);
    expect(rejections.map((r) => [r.txnAId, r.txnBId].sort())).toEqual([[oldRow, newRow].sort()]);

    await sync();
    expect(await getPendingInboxRows()).toEqual([]);
  });
});
