import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { inArray, sql } from "drizzle-orm";
import * as schema from "@/db/schema";
import { readDetectionEvidence } from "../store";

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
});
