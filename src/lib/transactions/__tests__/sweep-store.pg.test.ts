import { describe, it, expect, beforeEach, afterAll, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import * as schema from "@/db/schema";
import { createDbPendingSweepStore } from "../store";
import { sweepStalePending } from "../sweep";

/**
 * The pending sweep against a real Postgres: a series payment linked to a row
 * it removes (#444). Skipped unless `YITRA_PG_TEST_URL` names a migrated
 * throwaway database whose name starts with `yitra_wt` or `yitra_it`; it
 * deletes every bank credential, so it refuses any other name. All names and
 * figures invented.
 */
const url = process.env.YITRA_PG_TEST_URL;
const isThrowaway = !!url && /^\/yitra_(wt|it)/.test(new URL(url).pathname);

// The store writes through the app's `db`; point it at the throwaway database.
vi.mock("@/db", async () => {
  const { drizzle } = await import("drizzle-orm/postgres-js");
  const { default: postgres } = await import("postgres");
  const s = await import("@/db/schema");
  const client = postgres(process.env.YITRA_PG_TEST_URL ?? "postgres://unused@localhost/none", {
    max: 2,
  });
  return { db: drizzle(client, { schema: s }), client };
});

describe.skipIf(!isThrowaway)("a series payment linked to a swept pending row", () => {
  let db: Awaited<typeof import("@/db")>["db"];
  let accountId: string;
  let seriesId: string;

  const insert = async (status: "pending" | "completed", date: string) => {
    const [row] = await db
      .insert(schema.transactions)
      .values({
        bankAccountId: accountId,
        date,
        processedDate: date,
        description: "synthetic transfer",
        originalAmount: "-700.00",
        originalCurrency: "ILS",
        chargedAmount: "-700.00",
        type: "normal",
        status,
      })
      .returning({ id: schema.transactions.id });
    return row.id;
  };
  const link = (transactionId: string) =>
    db.insert(schema.recurringPayments).values({
      transactionId,
      recurringExpenseId: seriesId,
      settlesOn: "2026-06-10",
    });
  const linked = async () =>
    (
      await db
        .select({
          id: schema.recurringPayments.transactionId,
          on: schema.recurringPayments.settlesOn,
        })
        .from(schema.recurringPayments)
        .where(eq(schema.recurringPayments.recurringExpenseId, seriesId))
    ).map((r) => `${r.id} ${r.on}`);
  const sweep = () =>
    sweepStalePending({
      bankAccountId: accountId,
      windowStart: "2026-06-01",
      seenIds: new Set(),
      reportedPending: true,
      store: createDbPendingSweepStore(vi.fn(async () => {})),
    });

  const clear = async () => {
    await db.execute(sql`delete from recurring_expenses`);
    await db.execute(sql`delete from bank_credentials`);
  };

  beforeEach(async () => {
    ({ db } = await import("@/db"));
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
    [{ id: accountId }] = await db
      .insert(schema.bankAccounts)
      .values({ credentialId: credential.id, accountNumber: "000" })
      .returning({ id: schema.bankAccounts.id });
    [{ id: seriesId }] = await db
      .insert(schema.recurringExpenses)
      .values({
        patternFingerprint: "synthetic club::monthly",
        merchant: "synthetic club",
        expectedAmount: "700.00",
        expectedCadence: "monthly",
        nextExpectedDate: "2026-07-10",
      })
      .returning({ id: schema.recurringExpenses.id });
  });

  afterAll(async () => {
    if (!db) return;
    await clear();
    const { client } = (await import("@/db")) as unknown as { client: { end(): Promise<void> } };
    await client.end();
  });

  it("moves to the row it posted as", async () => {
    await link(await insert("pending", "2026-06-17"));
    const posted = await insert("completed", "2026-06-18");
    expect(await sweep()).toBe(1);
    expect(await linked()).toEqual([`${posted} 2026-06-10`]);
  });

  it("goes with a pending row that never posted", async () => {
    await link(await insert("pending", "2026-06-17"));
    expect(await sweep()).toBe(1);
    expect(await linked()).toEqual([]);
  });
});
