import { describe, it, expect } from "vitest";
import { runPostImportPipeline } from "@/lib/sync/post-import";
import type { AiStepDeps } from "@/lib/sync/ai-step";
import { rejectGroup } from "../inbox-ops";
import { createWorld, type WorldRow } from "./reconciliation-world";

async function sync(world: ReturnType<typeof createWorld>) {
  const events = [];
  for await (const e of runPostImportPipeline({
    reconciliationStore: world.reconciliation,
    runRecurring: async () => {},
    runAiStep: async function* () {},
    ai: {} as AiStepDeps,
    importSummary: { total: 0, byBank: {} },
  })) {
    events.push(e);
  }
  return events;
}

const installment = (id: string, bankAccountId: string): WorldRow => ({
  id,
  bankAccountId,
  bankType: "max",
  date: "2026-11-18",
  chargedAmount: -88,
  description: "ספה לדוגמה",
  installmentNumber: 3,
  installmentTotal: 10,
});

// The two card rows sum to this lump exactly, so P1 would claim both as its details.
const cardBill: WorldRow = {
  id: "bill",
  bankAccountId: "bank-1",
  bankType: "discount",
  date: "2026-11-22",
  chargedAmount: -176,
  description: "חיוב ויזה",
};

describe("a re-issued card pair on a sync", () => {
  it("is queued before P1 can claim its rows as settlement details", async () => {
    const world = createWorld([
      installment("old", "card-old"),
      installment("new", "card-new"),
      cardBill,
    ]);

    const [summary] = await sync(world);

    const group = world.groupOf("old");
    expect(group).not.toBeNull();
    expect(world.groupOf("new")).toBe(group);
    expect(world.groupOf("bill")).toBeNull();
    expect(summary).toMatchObject({ type: "reconciliation_summary", autoApplied: 0, queued: 1 });
  });

  it("is not proposed again once rejected", async () => {
    const world = createWorld([installment("old", "card-old"), installment("new", "card-new")]);

    await sync(world);
    await rejectGroup(world.groupOf("old")!, world.inbox);
    await sync(world);

    expect(world.pendingGroups()).toEqual([]);
  });

  it("holds its kept row out of P1, so the new card's bill that included it does not settle", async () => {
    // The new card's real cycle: the installment and one more purchase.
    const purchase: WorldRow = {
      id: "purchase",
      bankAccountId: "card-new",
      bankType: "max",
      date: "2026-11-21",
      chargedAmount: -100,
      description: "מכולת לדוגמה",
    };
    const bill: WorldRow = { ...cardBill, date: "2026-12-02", chargedAmount: -188 };

    const oneCard = createWorld([installment("new", "card-new"), purchase, bill]);
    await sync(oneCard);
    expect(oneCard.groupOf("bill")).not.toBeNull();

    const reissued = createWorld([
      installment("old", "card-old"),
      installment("new", "card-new"),
      purchase,
      bill,
    ]);
    await sync(reissued);
    expect(reissued.groupOf("new")).toBe(reissued.groupOf("old"));
    expect(reissued.groupOf("bill")).toBeNull();
    expect(reissued.groupOf("purchase")).toBeNull();
  });
});
