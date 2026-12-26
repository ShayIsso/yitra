import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { eq, inArray, sql } from "drizzle-orm";
import * as schema from "@/db/schema";
import {
  cancelSeries,
  deleteSeriesPayment,
  insertSeriesPayment,
  readDetectionEvidence,
} from "../store";

/**
 * The recurring evidence read against a real Postgres (#381): money-out rows
 * that aren't internal flows, plus the expense-typed credits that can mark one
 * a reversed posting, each with its category. Skipped unless
 * `YITRA_PG_TEST_URL` names a migrated throwaway database whose name starts
 * with `yitra_wt` or `yitra_it`; it deletes every bank credential (and so every
 * transaction), so it refuses any other name. All names and figures invented.
 */
const url = process.env.YITRA_PG_TEST_URL;
const isThrowaway = !!url && /^\/yitra_(wt|it)/.test(new URL(url).pathname);

const CATEGORY_NAMES = {
  expense: "synthetic evidence expense",
  transfer: "synthetic evidence transfer",
  income: "synthetic evidence income",
} as const;

describe.skipIf(!isThrowaway)("readDetectionEvidence on Postgres", () => {
  let client: ReturnType<typeof postgres>;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  const categoryId: Record<keyof typeof CATEGORY_NAMES, string> = {
    expense: "",
    transfer: "",
    income: "",
  };
  let accountId = "";

  const row = (
    description: string,
    date: string,
    amount: string,
    category: keyof typeof CATEGORY_NAMES | null,
  ) => ({
    bankAccountId: accountId,
    date,
    processedDate: date,
    description,
    originalAmount: amount,
    originalCurrency: "ILS",
    chargedAmount: amount,
    categoryId: category === null ? null : categoryId[category],
    type: "normal" as const,
    status: "completed" as const,
  });

  const clear = async () => {
    await db.execute(sql`delete from recurring_expenses`);
    await db.execute(sql`delete from bank_credentials`);
    await db
      .delete(schema.categories)
      .where(inArray(schema.categories.name, Object.values(CATEGORY_NAMES)));
  };

  beforeAll(() => {
    client = postgres(url!, { max: 2 });
    db = drizzle(client, { schema });
  });

  beforeEach(async () => {
    await clear();
    const [credential] = await db
      .insert(schema.bankCredentials)
      .values({
        bankType: "discount",
        displayName: "synthetic",
        encryptedCredentials: Buffer.from("x"),
        iv: Buffer.from("x"),
        authTag: Buffer.from("x"),
      })
      .returning({ id: schema.bankCredentials.id });
    const [account] = await db
      .insert(schema.bankAccounts)
      .values({ credentialId: credential.id, accountNumber: "000" })
      .returning({ id: schema.bankAccounts.id });
    accountId = account.id;
    for (const type of Object.keys(CATEGORY_NAMES) as (keyof typeof CATEGORY_NAMES)[]) {
      const [category] = await db
        .insert(schema.categories)
        .values({ name: CATEGORY_NAMES[type], type, icon: "x", color: "#000000" })
        .returning({ id: schema.categories.id });
      categoryId[type] = category.id;
    }
    await db
      .insert(schema.transactions)
      .values([
        row("expense debit", "2026-05-06", "-4000.00", "expense"),
        row("uncategorized debit", "2026-05-07", "-40.00", null),
        row("expense credit", "2026-05-08", "4000.00", "expense"),
        row("transfer debit", "2026-05-09", "-500.00", "transfer"),
        row("income credit", "2026-05-14", "9000.00", "income"),
        row("uncategorized credit", "2026-05-16", "20.00", null),
        row("before the window", "2026-01-05", "-4000.00", "expense"),
      ]);
  });

  afterAll(async () => {
    await clear();
    await client.end();
  });

  it("reads money-out rows and expense-typed credits since the cutoff, with their category", async () => {
    const rows = await readDetectionEvidence(db, "2026-02-01");
    expect(rows.every((r) => typeof r.id === "string")).toBe(true);
    expect(rows.map((r) => ({ ...r, id: undefined }))).toEqual([
      {
        description: "expense debit",
        date: "2026-05-06",
        chargedAmount: -4000,
        categoryId: categoryId.expense,
        categoryType: "expense",
      },
      {
        description: "uncategorized debit",
        date: "2026-05-07",
        chargedAmount: -40,
        categoryId: null,
        categoryType: null,
      },
      {
        description: "expense credit",
        date: "2026-05-08",
        chargedAmount: 4000,
        categoryId: categoryId.expense,
        categoryType: "expense",
      },
    ]);
  });

  it("carries a flagged settlement lump's role, and no role on an unflagged row", async () => {
    await db.insert(schema.transactions).values({
      ...row("card settlement", "2026-05-17", "-4000.00", "expense"),
      reconciliationRole: "settlement_lump",
    });
    const rows = await readDetectionEvidence(db, "2026-02-01");
    const byDescription = new Map(rows.map((r) => [r.description, r]));
    expect(byDescription.get("card settlement")).toMatchObject({
      reconciliationRole: "settlement_lump",
    });
    expect(byDescription.get("expense debit")).toBeDefined();
    expect(byDescription.get("expense debit")!.reconciliationRole).toBeUndefined();
  });

  it("carries the user's own name for a row", async () => {
    await db
      .update(schema.transactions)
      .set({ customDescription: "my name" })
      .where(eq(schema.transactions.description, "expense debit"));
    const rows = await readDetectionEvidence(db, "2026-02-01");
    expect(rows.map((r) => r.customDescription)).toEqual(["my name", undefined, undefined]);
  });

  describe("a transaction linked to the series it paid (#444)", () => {
    const seriesRow = (merchant: string) => ({
      patternFingerprint: `${merchant}::monthly`,
      merchant,
      expectedAmount: "40.00",
      expectedCadence: "monthly" as const,
      nextExpectedDate: "2026-06-01",
    });
    const links = () => db.select().from(schema.recurringPayments);

    async function setup() {
      const [club, gym] = await db
        .insert(schema.recurringExpenses)
        .values([seriesRow("synthetic club"), seriesRow("synthetic gym")])
        .returning({ id: schema.recurringExpenses.id });
      const debit = (await readDetectionEvidence(db, "2026-02-01"))[0];
      return { club: club.id, gym: gym.id, transactionId: debit.id };
    }

    it("comes with the evidence, once, naming its series", async () => {
      const { club, transactionId } = await setup();
      expect(
        await insertSeriesPayment(db, { seriesId: club, transactionId, settlesOn: "2026-05-01" }),
      ).toBe(true);
      const rows = await readDetectionEvidence(db, "2026-02-01");
      expect(rows.map((r) => r.paysSeriesId)).toEqual([club, undefined, undefined]);
      expect(rows.map((r) => r.settlesOn)).toEqual(["2026-05-01", undefined, undefined]);
    });

    it("comes without a due day when stored before links had one (#446)", async () => {
      const { club, transactionId } = await setup();
      await db.insert(schema.recurringPayments).values({ transactionId, recurringExpenseId: club });
      const [first] = await readDetectionEvidence(db, "2026-02-01");
      expect(first).toMatchObject({ paysSeriesId: club });
      expect(first.settlesOn).toBeUndefined();
    });

    it("pays one series at most: a second link writes nothing and says so", async () => {
      const { club, gym, transactionId } = await setup();
      await insertSeriesPayment(db, { seriesId: club, transactionId, settlesOn: "2026-05-01" });
      expect(
        await insertSeriesPayment(db, { seriesId: gym, transactionId, settlesOn: "2026-05-01" }),
      ).toBe(false);
      expect(await links()).toMatchObject([{ transactionId, recurringExpenseId: club }]);
    });

    it("is undone only for the series it names", async () => {
      const { club, gym, transactionId } = await setup();
      await insertSeriesPayment(db, { seriesId: club, transactionId, settlesOn: "2026-05-01" });
      await deleteSeriesPayment(db, { seriesId: gym, transactionId });
      expect(await links()).toHaveLength(1);
      await deleteSeriesPayment(db, { seriesId: club, transactionId });
      expect(await links()).toEqual([]);
    });

    it("is freed when its series is canceled, leaving other series' links", async () => {
      const { club, gym, transactionId } = await setup();
      const second = (await readDetectionEvidence(db, "2026-02-01"))[1].id;
      await insertSeriesPayment(db, { seriesId: club, transactionId, settlesOn: "2026-05-01" });
      await insertSeriesPayment(db, {
        seriesId: gym,
        transactionId: second,
        settlesOn: "2026-05-01",
      });
      await cancelSeries(club, db);
      expect(await links()).toMatchObject([{ transactionId: second, recurringExpenseId: gym }]);
      const [row] = await db
        .select({ status: schema.recurringExpenses.status })
        .from(schema.recurringExpenses)
        .where(eq(schema.recurringExpenses.id, club));
      expect(row.status).toBe("canceled");
    });

    it("goes with its transaction, and with its series", async () => {
      const { club, transactionId } = await setup();
      await insertSeriesPayment(db, { seriesId: club, transactionId, settlesOn: "2026-05-01" });
      await db.delete(schema.transactions).where(eq(schema.transactions.id, transactionId));
      expect(await links()).toEqual([]);

      const [next] = await readDetectionEvidence(db, "2026-02-01");
      await insertSeriesPayment(db, {
        seriesId: club,
        transactionId: next.id,
        settlesOn: "2026-05-01",
      });
      await db.delete(schema.recurringExpenses).where(eq(schema.recurringExpenses.id, club));
      expect(await links()).toEqual([]);
    });
  });
});
