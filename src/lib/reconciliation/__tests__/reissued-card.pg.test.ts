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
import {
  approveGroup,
  rejectGroup,
  REISSUED_CARD_INCOMPLETE,
  REISSUED_CARD_KEPT_NOT_COUNTED,
  REISSUED_CARD_NO_TRANSFER_CATEGORY,
  REISSUED_CARD_UNDO_WAITING,
  undoTransaction,
} from "../inbox-ops";
import { drizzleInboxStore, getPendingInboxRows } from "../inbox-store";
import { drizzleReconciliationStore } from "../store";
import { reissuedCardHistoryPass } from "../history-pass";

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
const SYNTHETIC_CATEGORIES = [
  "העברה פנימית",
  "ריהוט לדוגמה",
  "הסדרה - כרטיס אשראי",
  "חיוב לדוגמה",
  "התעלמות לדוגמה",
];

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
  let settlementId: string;
  let billCategoryId: string;
  let ignoredId: string;
  let oldAccount: string;
  let newAccount: string;
  let bankAccount: string;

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

  /** A bank-account row; a `חיוב ויזה` one is a card bill P1 can settle. */
  const bankRow = (date: string, amount: string, description: string, categoryId?: string) => ({
    bankAccountId: bankAccount,
    date,
    processedDate: date,
    description,
    originalAmount: amount,
    originalCurrency: "ILS",
    chargedAmount: amount,
    type: "normal" as const,
    status: "completed" as const,
    categoryId: categoryId ?? null,
    categorySource: categoryId ? ("ai" as const) : null,
  });

  async function insert(row: typeof schema.transactions.$inferInsert): Promise<string> {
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
    [{ id: settlementId }] = await db
      .insert(schema.categories)
      .values({ name: "הסדרה - כרטיס אשראי", type: "transfer", icon: "x", color: "#000000" })
      .returning({ id: schema.categories.id });
    [{ id: billCategoryId }] = await db
      .insert(schema.categories)
      .values({ name: "חיוב לדוגמה", type: "expense", icon: "x", color: "#000000" })
      .returning({ id: schema.categories.id });
    [{ id: ignoredId }] = await db
      .insert(schema.categories)
      .values({ name: "התעלמות לדוגמה", type: "ignore", icon: "x", color: "#000000" })
      .returning({ id: schema.categories.id });
    const [bank] = await db
      .insert(schema.bankCredentials)
      .values({
        bankType: "discount",
        displayName: "synthetic bank",
        encryptedCredentials: Buffer.from("x"),
        iv: Buffer.from("x"),
        authTag: Buffer.from("x"),
      })
      .returning({ id: schema.bankCredentials.id });
    [{ id: bankAccount }] = await db
      .insert(schema.bankAccounts)
      .values({ credentialId: bank.id, accountNumber: "9001" })
      .returning({ id: schema.bankAccounts.id });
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

  const reconciliationOf = async (id: string) =>
    (
      await db
        .select({
          group: schema.transactions.reconciliationGroupId,
          role: schema.transactions.reconciliationRole,
          confirmed: sql<boolean>`${schema.transactions.reconciliationConfirmedAt} is not null`,
          categoryId: schema.transactions.categoryId,
        })
        .from(schema.transactions)
        .where(eq(schema.transactions.id, id))
    )[0];

  const pendingIds = async () => (await getPendingInboxRows()).map((r) => r.id).sort();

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

  describe("an approval that would leave a total wrong", () => {
    /** The pair, with the new card's row, the one approval keeps, categorized as given. */
    async function seedWithKept(kept: () => { categoryId: string | null }) {
      await insert(installment(oldAccount, 1, "2026-09-18"));
      await insert(installment(oldAccount, 2, "2026-10-18"));
      const oldRow = await insert(installment(oldAccount, 3, "2026-11-18"));
      const { categoryId } = kept();
      const newRow = await insert({
        ...installment(newAccount, 3, "2026-11-18"),
        categoryId,
        categorySource: categoryId === null ? null : "user",
      });
      await sync();
      const groupId = (await reconciliationOf(oldRow)).group!;
      expect((await reconciliationOf(newRow)).group).toBe(groupId);
      return { oldRow, newRow, groupId };
    }

    async function expectStillQueued(oldRow: string, newRow: string) {
      expect(await pendingIds()).toEqual([oldRow, newRow].sort());
      expect(await reconciliationOf(oldRow)).toMatchObject({
        role: "reissued_card_pair",
        confirmed: false,
        categoryId: furnitureId,
      });
      expect(await db.select().from(schema.reconciliationRejections)).toEqual([]);
    }

    it.each([
      ["uncategorized", () => ({ categoryId: null })],
      ["ignored", () => ({ categoryId: ignoredId })],
      ["an internal transfer", () => ({ categoryId: transferId })],
    ])(
      "is refused while the row that stays is %s, moving no figure and keeping the pair queued",
      async (_, kept) => {
        const { oldRow, newRow, groupId } = await seedWithKept(kept);
        const before = await novemberFigures();
        expect(before.expenses).toBe(88);

        expect(await approveGroup(groupId, drizzleInboxStore)).toEqual({
          error: REISSUED_CARD_KEPT_NOT_COUNTED,
          refused: true,
        });

        expect(await novemberFigures()).toEqual(before);
        expect(await reconciliationOf(newRow)).toMatchObject({ categoryId: kept().categoryId });
        await expectStillQueued(oldRow, newRow);
      },
    );

    it("goes through once the owner categorizes the row that stays, and the charge counts once", async () => {
      const { oldRow, newRow, groupId } = await seedWithKept(() => ({ categoryId: null }));
      expect(await approveGroup(groupId, drizzleInboxStore)).toMatchObject({ refused: true });

      await db
        .update(schema.transactions)
        .set({ categoryId: furnitureId, categorySource: "user" })
        .where(eq(schema.transactions.id, newRow));
      expect(await novemberFigures()).toMatchObject({ expenses: 176, category: 176 });

      expect(await approveGroup(groupId, drizzleInboxStore)).toEqual({});

      expect(await categoryOf(oldRow)).toBe(transferId);
      expect(await novemberFigures()).toEqual({
        expenses: 88,
        category: 88,
        merchant: 88,
        chartBar: 88,
        recurringEvidence: 3,
      });
    });

    it("leaves a pair the owner already fixed by hand as it was when he rejects it", async () => {
      const { oldRow, newRow, groupId } = await seedWithKept(() => ({ categoryId: ignoredId }));
      const before = await novemberFigures();

      expect(await rejectGroup(groupId, drizzleInboxStore)).toEqual({});

      expect(await reconciliationOf(oldRow)).toMatchObject({
        group: null,
        categoryId: furnitureId,
      });
      expect(await reconciliationOf(newRow)).toMatchObject({ group: null, categoryId: ignoredId });
      expect(await novemberFigures()).toEqual(before);
    });

    it("is refused when the internal-transfer category is no longer a transfer type", async () => {
      const { oldRow, newRow, groupId } = await seedWithKept(() => ({ categoryId: furnitureId }));
      await db
        .update(schema.categories)
        .set({ type: "expense" })
        .where(eq(schema.categories.id, transferId));
      const before = await novemberFigures();

      expect(await approveGroup(groupId, drizzleInboxStore)).toEqual({
        error: REISSUED_CARD_NO_TRANSFER_CATEGORY,
        refused: true,
      });

      expect(await novemberFigures()).toEqual(before);
      await expectStillQueued(oldRow, newRow);
    });

    it("confirms, frees and records nothing when the duplicate left the group before the confirm's flip", async () => {
      const { oldRow, newRow, groupId } = await seedWithKept(() => ({ categoryId: furnitureId }));
      await drizzleInboxStore.clearRows([oldRow]);

      await drizzleInboxStore.confirmGroup(
        groupId,
        new Date(),
        [
          {
            txnId: oldRow,
            categoryId: transferId,
            categorySource: "user",
            keepUserCategory: false,
          },
        ],
        { txnIds: [newRow], rejections: [[newRow, oldRow]] },
      );

      expect(await reconciliationOf(newRow)).toMatchObject({
        group: groupId,
        role: "reissued_card_pair",
        confirmed: false,
      });
      expect(await categoryOf(oldRow)).toBe(furnitureId);
      expect(await db.select().from(schema.reconciliationRejections)).toEqual([]);
    });

    it("is refused when there is no internal-transfer category to flip the duplicate to", async () => {
      const { oldRow, newRow, groupId } = await seedWithKept(() => ({ categoryId: furnitureId }));
      await db.delete(schema.categories).where(eq(schema.categories.id, transferId));
      const before = await novemberFigures();
      expect(before.expenses).toBe(176);

      expect(await approveGroup(groupId, drizzleInboxStore)).toEqual({
        error: REISSUED_CARD_NO_TRANSFER_CATEGORY,
        refused: true,
      });

      expect(await novemberFigures()).toEqual(before);
      await expectStillQueued(oldRow, newRow);
    });
  });

  describe("a confirmed pair", () => {
    async function confirmThePair() {
      const { oldRow, newRow } = await seedThePair();
      await sync();
      const [row] = await getPendingInboxRows();
      await approveGroup(row.reconciliationGroupId, drizzleInboxStore);
      return { oldRow, newRow, groupId: row.reconciliationGroupId };
    }

    it("releases the kept row and records the pair, so a later sync never proposes it again", async () => {
      const { oldRow, newRow, groupId } = await confirmThePair();

      expect(await reconciliationOf(newRow)).toEqual({
        group: null,
        role: null,
        confirmed: false,
        categoryId: furnitureId,
      });
      expect(await reconciliationOf(oldRow)).toEqual({
        group: groupId,
        role: "reissued_card_pair",
        confirmed: true,
        categoryId: transferId,
      });
      const rejections = await db.select().from(schema.reconciliationRejections);
      expect(rejections.map((r) => [r.txnAId, r.txnBId].sort())).toEqual([[oldRow, newRow].sort()]);

      await sync();
      expect(await getPendingInboxRows()).toEqual([]);
      expect((await novemberFigures()).expenses).toBe(88);
    });

    it("on undo releases the duplicate to its rule result, leaves the kept row free and does not propose the pair again", async () => {
      const { oldRow, newRow, groupId } = await confirmThePair();

      const members = await drizzleInboxStore.getGroupMembers(groupId);
      expect(await undoTransaction(oldRow, members, drizzleInboxStore)).toEqual({});

      // No rule matches the invented description, so the duplicate is left
      // uncategorized: it leaves the expense figures and is recurring
      // evidence again.
      expect(await reconciliationOf(oldRow)).toEqual({
        group: null,
        role: null,
        confirmed: false,
        categoryId: null,
      });
      expect(await reconciliationOf(newRow)).toMatchObject({
        group: null,
        categoryId: furnitureId,
      });
      const rejections = await db.select().from(schema.reconciliationRejections);
      expect(rejections.map((r) => [r.txnAId, r.txnBId].sort()).sort()).toEqual(
        [[oldRow, newRow].sort(), [oldRow, oldRow]].sort(),
      );
      expect(await novemberFigures()).toEqual({
        expenses: 88,
        category: 88,
        merchant: 88,
        chartBar: 88,
        recurringEvidence: 4,
      });

      await sync();
      expect(await getPendingInboxRows()).toEqual([]);
    });
  });

  describe("a pair whose old-card row a card-bill group already holds", () => {
    /**
     * Sync 1 sees only the old card: the ₪88 bill of the 27th settles against
     * installment 3, the one card row within 35 days. The new card's copy
     * arrives before sync 2.
     */
    async function settleTheOldRowFirst(bill: ReturnType<typeof bankRow>) {
      await insert(installment(oldAccount, 1, "2026-09-18"));
      await insert(installment(oldAccount, 2, "2026-10-18"));
      const oldRow = await insert(installment(oldAccount, 3, "2026-11-18"));
      const lump = await insert(bill);
      await sync();
      const settlement = await reconciliationOf(lump);
      expect(await reconciliationOf(oldRow)).toMatchObject({
        group: settlement.group,
        role: "settlement_detail",
      });
      const newRow = await insert(installment(newAccount, 3, "2026-11-18"));
      return { oldRow, newRow, lump, settlement };
    }

    const autoSettledBill = () => bankRow("2026-11-27", "-88.00", "חיוב ויזה");
    const queuedBill = () => bankRow("2026-11-27", "-88.00", "חיוב כרטיס", billCategoryId);
    /**
     * Before the pair is proposed, with the queued bill: month totals and the
     * chart follow type, so the expense-typed lump P1 never re-types counts
     * beside both installment rows; its `settlement_lump` flag keeps it out of
     * the category and merchant figures.
     */
    const QUEUED_BILL_BEFORE = {
      expenses: 264,
      category: 176,
      merchant: 176,
      chartBar: 264,
      recurringEvidence: 4,
    };

    it("is proposed from a confirmed card-bill group, whose lone lump stays as it was, and moves no figure until confirmed", async () => {
      const { oldRow, newRow, lump, settlement } = await settleTheOldRowFirst(autoSettledBill());
      expect(settlement).toMatchObject({
        role: "settlement_lump",
        confirmed: true,
        categoryId: settlementId,
      });
      const before = await novemberFigures();
      expect(before).toEqual({
        expenses: 176,
        category: 176,
        merchant: 176,
        chartBar: 176,
        recurringEvidence: 4,
      });

      await sync();

      expect(await pendingIds()).toEqual([oldRow, newRow].sort());
      expect(await reconciliationOf(lump)).toEqual(settlement);
      expect(await novemberFigures()).toEqual(before);

      const [row] = await getPendingInboxRows();
      expect(await approveGroup(row.reconciliationGroupId, drizzleInboxStore)).toEqual({});

      expect(await novemberFigures()).toEqual({
        expenses: 88,
        category: 88,
        merchant: 88,
        chartBar: 88,
        recurringEvidence: 3,
      });
      expect(await reconciliationOf(lump)).toEqual(settlement);

      const members = await drizzleInboxStore.getGroupMembers(row.reconciliationGroupId);
      await undoTransaction(oldRow, members, drizzleInboxStore);

      expect(await reconciliationOf(lump)).toEqual(settlement);
      expect(await novemberFigures()).toEqual({
        expenses: 88,
        category: 88,
        merchant: 88,
        chartBar: 88,
        recurringEvidence: 4,
      });
    });

    it("never re-types the row a pair is left with after an undo took the other, nor approves it", async () => {
      const { oldRow, newRow, settlement } = await settleTheOldRowFirst(autoSettledBill());
      // The owner's undo of the bill's detail reads the group; a sync then
      // takes the detail into a pair before the undo clears it by id.
      const read = await drizzleInboxStore.getGroupMembers(settlement.group!);
      await sync();
      const pairGroup = (await reconciliationOf(newRow)).group!;
      expect(await undoTransaction(oldRow, read, drizzleInboxStore)).toEqual({});
      expect((await drizzleInboxStore.getGroupMembers(pairGroup)).map((m) => m.id)).toEqual([
        newRow,
      ]);
      expect((await getPendingInboxRows()).map((r) => [r.id, r.reissuedCardKept])).toEqual([
        [newRow, null],
      ]);
      const before = await novemberFigures();

      expect(await approveGroup(pairGroup, drizzleInboxStore)).toEqual({
        error: REISSUED_CARD_INCOMPLETE,
        refused: true,
      });
      expect(await reconciliationOf(newRow)).toMatchObject({ group: pairGroup, confirmed: false });

      expect(await rejectGroup(pairGroup, drizzleInboxStore)).toEqual({});
      expect(await reconciliationOf(newRow)).toMatchObject({
        group: null,
        categoryId: furnitureId,
      });
      expect(await novemberFigures()).toEqual(before);
    });

    it("refuses an undo the sheet offered for the bill's detail once a sync took it into a waiting pair", async () => {
      const { oldRow, newRow, lump, settlement } = await settleTheOldRowFirst(autoSettledBill());
      await sync();
      const before = await novemberFigures();
      // As the undo action does: the row's group as it stands now.
      const groupId = (await reconciliationOf(oldRow)).group!;
      const members = await drizzleInboxStore.getGroupMembers(groupId);

      expect(await undoTransaction(oldRow, members, drizzleInboxStore)).toEqual({
        error: REISSUED_CARD_UNDO_WAITING,
      });

      expect(await pendingIds()).toEqual([oldRow, newRow].sort());
      expect(await db.select().from(schema.reconciliationRejections)).toEqual([]);
      expect(await reconciliationOf(lump)).toEqual(settlement);
      expect(await novemberFigures()).toEqual(before);
    });

    it("frees both rows on reject; the freed row does not rejoin the card-bill group", async () => {
      const { oldRow, newRow, lump, settlement } = await settleTheOldRowFirst(autoSettledBill());
      const before = await novemberFigures();
      await sync();

      const [row] = await getPendingInboxRows();
      await rejectGroup(row.reconciliationGroupId, drizzleInboxStore);
      await sync();

      expect(await reconciliationOf(oldRow)).toMatchObject({
        group: null,
        categoryId: furnitureId,
      });
      expect(await reconciliationOf(newRow)).toMatchObject({
        group: null,
        categoryId: furnitureId,
      });
      expect(await reconciliationOf(lump)).toEqual(settlement);
      expect(await getPendingInboxRows()).toEqual([]);
      expect(await novemberFigures()).toEqual(before);
    });

    it("leaves a queued card-bill group's lone lump queued as it was, and moves no figure", async () => {
      const { oldRow, newRow, lump, settlement } = await settleTheOldRowFirst(queuedBill());
      expect(settlement).toMatchObject({
        role: "settlement_lump",
        confirmed: false,
        categoryId: billCategoryId,
      });
      expect(await novemberFigures()).toEqual(QUEUED_BILL_BEFORE);

      await sync();

      expect(await pendingIds()).toEqual([lump, oldRow, newRow].sort());
      expect(await reconciliationOf(lump)).toEqual(settlement);
      expect(await novemberFigures()).toEqual(QUEUED_BILL_BEFORE);

      const pair = (await reconciliationOf(oldRow)).group!;
      await approveGroup(pair, drizzleInboxStore);

      expect(await reconciliationOf(lump)).toEqual(settlement);
      expect(await novemberFigures()).toEqual({
        expenses: 176,
        category: 88,
        merchant: 88,
        chartBar: 176,
        recurringEvidence: 3,
      });

      await undoTransaction(
        oldRow,
        await drizzleInboxStore.getGroupMembers(pair),
        drizzleInboxStore,
      );

      expect(await reconciliationOf(lump)).toEqual(settlement);
      expect(await novemberFigures()).toEqual({
        expenses: 176,
        category: 88,
        merchant: 88,
        chartBar: 176,
        recurringEvidence: 4,
      });
    });

    it("frees both rows on reject beside a queued lone lump, which stays as it was", async () => {
      const { oldRow, newRow, lump, settlement } = await settleTheOldRowFirst(queuedBill());
      await sync();

      await rejectGroup((await reconciliationOf(oldRow)).group!, drizzleInboxStore);

      expect(await reconciliationOf(oldRow)).toMatchObject({
        group: null,
        categoryId: furnitureId,
      });
      expect(await reconciliationOf(newRow)).toMatchObject({
        group: null,
        categoryId: furnitureId,
      });
      expect(await reconciliationOf(lump)).toEqual(settlement);
      expect(await novemberFigures()).toEqual(QUEUED_BILL_BEFORE);
    });

    it("never resets the category of a row a sync took into a pair after a reject read it", async () => {
      const { oldRow } = await settleTheOldRowFirst(queuedBill());
      await sync();

      await drizzleInboxStore.setCategory(oldRow, null, "reject");

      expect(await reconciliationOf(oldRow)).toMatchObject({
        role: "reissued_card_pair",
        categoryId: furnitureId,
      });
    });

    it("lets the queued lone-lump group be approved as it stands, re-typing nothing", async () => {
      const { lump, settlement } = await settleTheOldRowFirst(queuedBill());
      await sync();

      expect(await approveGroup(settlement.group!, drizzleInboxStore)).toEqual({});

      expect(await reconciliationOf(lump)).toEqual({ ...settlement, confirmed: true });
      expect(await novemberFigures()).toEqual(QUEUED_BILL_BEFORE);
    });

    it("lets the queued lone-lump group be rejected, which resets its lump as rejecting any card-bill group does", async () => {
      const { lump, settlement } = await settleTheOldRowFirst(queuedBill());
      await sync();

      expect(await rejectGroup(settlement.group!, drizzleInboxStore)).toEqual({});

      expect(await reconciliationOf(lump)).toEqual({
        group: null,
        role: null,
        confirmed: false,
        categoryId: null,
      });
      // No rule matches the invented bill, so the `ai` category goes and the
      // lump counts in no total: what rejecting any card-bill group does today.
      expect(await novemberFigures()).toEqual({
        expenses: 176,
        category: 176,
        merchant: 176,
        chartBar: 176,
        recurringEvidence: 4,
      });
    });

    it("takes the twins from two card-bill groups, each left with its lone lump as it was", async () => {
      const { oldRow, newRow } = await seedThePair();
      const lumps: string[] = [];
      for (const [i, detail] of [oldRow, newRow].entries()) {
        const lump = await insert(bankRow(`2026-11-2${i + 1}`, "-88.00", "חיוב ויזה"));
        await drizzleReconciliationStore.applyAutoReconciliation({
          groupId: ["7b2c3d4e-5f6a-4b7c-8d9e-0f1a2b3c4d5e", "8c3d4e5f-6a7b-4c8d-9e0f-1a2b3c4d5e6f"][
            i
          ],
          bankLumpId: lump,
          cardDetailIds: [detail],
          confidence: 1,
          settlementCategoryId: settlementId,
        });
        lumps.push(lump);
      }
      const settlements = await Promise.all(lumps.map(reconciliationOf));
      const before = await novemberFigures();

      await sync();

      expect(await pendingIds()).toEqual([oldRow, newRow].sort());
      expect(await Promise.all(lumps.map(reconciliationOf))).toEqual(settlements);
      expect(await novemberFigures()).toEqual(before);
    });

    it("keeps a card-bill group that still holds another card row as it was", async () => {
      await insert(installment(oldAccount, 1, "2026-09-18"));
      await insert(installment(oldAccount, 2, "2026-10-18"));
      const oldRow = await insert(installment(oldAccount, 3, "2026-11-18"));
      const purchase = await insert({
        ...installment(oldAccount, 1, "2026-11-21", "-100.00"),
        description: "מכולת לדוגמה",
        type: "normal",
        installmentNumber: null,
        installmentTotal: null,
      });
      const lump = await insert(bankRow("2026-11-27", "-188.00", "חיוב ויזה"));
      await sync();
      const settlement = await reconciliationOf(lump);
      expect(await reconciliationOf(purchase)).toMatchObject({
        group: settlement.group,
        role: "settlement_detail",
        confirmed: true,
      });
      await insert(installment(newAccount, 3, "2026-11-18"));

      await sync();

      expect((await reconciliationOf(oldRow)).role).toBe("reissued_card_pair");
      expect(await reconciliationOf(lump)).toEqual(settlement);
      expect(await reconciliationOf(purchase)).toMatchObject({
        group: settlement.group,
        role: "settlement_detail",
        confirmed: true,
      });
    });
  });

  it("settles the new card's bill with the kept row on the sync after confirm", async () => {
    const { oldRow, newRow } = await seedThePair();
    const purchase = await insert({
      ...installment(newAccount, 1, "2026-11-21", "-100.00"),
      description: "מכולת לדוגמה",
      type: "normal",
      installmentNumber: null,
      installmentTotal: null,
    });
    const bill = await insert(bankRow("2026-12-02", "-188.00", "חיוב ויזה"));
    await sync();
    expect((await reconciliationOf(bill)).group).toBeNull();

    await approveGroup((await reconciliationOf(oldRow)).group!, drizzleInboxStore);
    await sync();

    const settlement = await reconciliationOf(bill);
    expect(settlement).toMatchObject({
      role: "settlement_lump",
      confirmed: true,
      categoryId: settlementId,
    });
    expect((await reconciliationOf(newRow)).group).toBe(settlement.group);
    expect((await reconciliationOf(purchase)).group).toBe(settlement.group);
    expect((await reconciliationOf(oldRow)).role).toBe("reissued_card_pair");
  });

  describe("the one-off history pass", () => {
    /**
     * History from before this change: a pair older than the sync's 90-day
     * read, and a pair a card bill settled with both twins as its details.
     */
    async function seedHistory() {
      const armchair = (bankAccountId: string) => ({
        ...installment(bankAccountId, 2, "2026-06-18", "-140.00"),
        description: "כורסה לדוגמה",
      });
      const oldPair = [await insert(armchair(oldAccount)), await insert(armchair(newAccount))];
      const { oldRow, newRow } = await seedThePair();
      const lump = await insert(bankRow("2026-11-27", "-176.00", "חיוב ויזה"));
      await drizzleReconciliationStore.applyAutoReconciliation({
        groupId: "6a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d",
        bankLumpId: lump,
        cardDetailIds: [oldRow, newRow],
        confidence: 1,
        settlementCategoryId: settlementId,
      });
      return { oldPair, settledPair: [oldRow, newRow], lump };
    }

    it("counts in a dry run and writes nothing", async () => {
      const { lump } = await seedHistory();
      const settlement = await reconciliationOf(lump);
      const before = await novemberFigures();

      expect(await reissuedCardHistoryPass(drizzleReconciliationStore, "dry-run")).toEqual({
        found: 2,
        heldByCardBills: 1,
        queued: 0,
      });

      expect(await getPendingInboxRows()).toEqual([]);
      expect(await reconciliationOf(lump)).toEqual(settlement);
      expect(await novemberFigures()).toEqual(before);
    });

    it("queues older pairs and pairs a card bill holds, leaving the bill's lone lump as it was", async () => {
      const { oldPair, settledPair, lump } = await seedHistory();
      const settlement = await reconciliationOf(lump);
      const before = await novemberFigures();

      expect(await reissuedCardHistoryPass(drizzleReconciliationStore, "apply")).toEqual({
        found: 2,
        heldByCardBills: 1,
        queued: 2,
      });

      expect(await pendingIds()).toEqual([...oldPair, ...settledPair].sort());
      expect(await reconciliationOf(lump)).toEqual(settlement);
      expect(await novemberFigures()).toEqual(before);
    });

    it("queues nothing new on a second run, nor after a pair is rejected or confirmed", async () => {
      const { oldPair } = await seedHistory();
      await reissuedCardHistoryPass(drizzleReconciliationStore, "apply");
      const again = await reissuedCardHistoryPass(drizzleReconciliationStore, "apply");
      expect(again).toEqual({ found: 0, heldByCardBills: 0, queued: 0 });

      const rows = await getPendingInboxRows();
      const older = rows.find((r) => r.id === oldPair[0])!.reconciliationGroupId;
      const settled = rows.find((r) => r.id !== oldPair[0] && r.id !== oldPair[1])!;
      await rejectGroup(older, drizzleInboxStore);
      await approveGroup(settled.reconciliationGroupId, drizzleInboxStore);

      expect(await reissuedCardHistoryPass(drizzleReconciliationStore, "apply")).toEqual({
        found: 0,
        heldByCardBills: 0,
        queued: 0,
      });
      expect(await getPendingInboxRows()).toEqual([]);
    });
  });
});
