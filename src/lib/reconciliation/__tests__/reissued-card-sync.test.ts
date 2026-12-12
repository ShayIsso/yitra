import { describe, it, expect, vi } from "vitest";
import { runPostImportPipeline } from "@/lib/sync/post-import";
import type { AiStepDeps } from "@/lib/sync/ai-step";
import { approveGroup, rejectGroup } from "../inbox-ops";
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
  categoryId: "cat-furniture",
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

  it("loses only its own step when queueing fails, as before migration 0012 is applied", async () => {
    const world = createWorld([
      installment("old", "card-old"),
      installment("new", "card-new"),
      {
        id: "bit-bank",
        bankAccountId: "bank-1",
        bankType: "discount",
        date: "2026-11-21",
        chargedAmount: -40,
        description: "ביט",
      },
      {
        id: "bit-card",
        bankAccountId: "card-other",
        bankType: "visaCal",
        date: "2026-11-21",
        chargedAmount: -40,
        description: "ביט",
      },
    ]);
    world.reconciliation.queueReissuedCardPair = async () => {
      throw new Error('invalid input value for enum reconciliation_role: "reissued_card_pair"');
    };
    const quiet = vi.spyOn(console, "error");
    let recurringRan = false;

    const events = [];
    for await (const e of runPostImportPipeline({
      reconciliationStore: world.reconciliation,
      runRecurring: async () => {
        recurringRan = true;
      },
      runAiStep: async function* () {},
      ai: {} as AiStepDeps,
      importSummary: { total: 0, byBank: {} },
    })) {
      events.push(e);
    }

    expect(events.map((e) => e.type)).toEqual(["reconciliation_summary", "sync_complete"]);
    expect(events[0]).toMatchObject({ queued: 1 });
    expect(world.groupOf("bit-bank")).toBe(world.groupOf("bit-card"));
    expect(world.groupOf("old")).toBeNull();
    expect(recurringRan).toBe(true);
    expect(quiet).not.toHaveBeenCalled();
    quiet.mockRestore();
  });

  it("is not proposed again once rejected", async () => {
    const world = createWorld([installment("old", "card-old"), installment("new", "card-new")]);

    await sync(world);
    await rejectGroup(world.groupOf("old")!, world.inbox);
    await sync(world);

    expect(world.pendingGroups()).toEqual([]);
  });

  it("frees its kept row on confirm, so the new card's bill that included it settles on the next sync", async () => {
    // The new card's real cycle: the installment and one more purchase. The old
    // card's account starts earlier, so the new card's row is the one kept.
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

    const reissued = createWorld(
      [
        { ...installment("old-2", "card-old"), date: "2026-10-18", installmentNumber: 2 },
        installment("old", "card-old"),
        installment("new", "card-new"),
        purchase,
        bill,
      ],
      { transferCategory: true },
    );
    await sync(reissued);
    const pair = reissued.groupOf("old")!;
    expect(reissued.groupOf("new")).toBe(pair);
    expect(reissued.groupOf("bill")).toBeNull();

    expect(await approveGroup(pair, reissued.inbox)).toEqual({});
    expect(reissued.groupOf("new")).toBeNull();
    await sync(reissued);

    const settlement = reissued.groupOf("bill");
    expect(settlement).not.toBeNull();
    expect(reissued.groupOf("new")).toBe(settlement);
    expect(reissued.groupOf("purchase")).toBe(settlement);
    expect(reissued.groupOf("old")).toBe(pair);
  });
});
