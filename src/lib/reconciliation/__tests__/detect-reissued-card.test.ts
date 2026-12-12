import { describe, it, expect } from "vitest";
import { detectReissuedCardPair } from "../detect-reissued-card";
import { toRejectedPairs } from "../rejected-pairs";
import type { ReconciliationTransaction } from "../types";

/** The ticket's invented example: installment 3 of a ₪88 plan of 10, dated the 18th. */
function installment(
  id: string,
  bankAccountId: string,
  overrides: Partial<ReconciliationTransaction> = {},
): ReconciliationTransaction {
  return {
    id,
    bankAccountId,
    bankType: "max",
    date: "2026-11-18",
    chargedAmount: -88,
    description: "ספה לדוגמה",
    categoryId: null,
    reconciliationGroupId: null,
    status: "completed",
    installmentNumber: 3,
    installmentTotal: 10,
    ...overrides,
  };
}

describe("detectReissuedCardPair", () => {
  it("pairs one installment listed on two card numbers of one institution", () => {
    const oldCard = installment("old", "card-old");
    const newCard = installment("new", "card-new");

    expect(detectReissuedCardPair([oldCard, newCard])).toEqual([
      { kind: "reissued_card", sides: [oldCard, newCard], confidence: 0.9 },
    ]);
  });

  it("never pairs two matching rows on one account: they are two real charges", () => {
    expect(
      detectReissuedCardPair([installment("a", "card-1"), installment("b", "card-1")]),
    ).toEqual([]);
  });

  it("never pairs rows on two institutions", () => {
    expect(
      detectReissuedCardPair([
        installment("a", "card-1", { bankType: "max" }),
        installment("b", "card-2", { bankType: "visaCal" }),
      ]),
    ).toEqual([]);
  });

  it.each<[string, Partial<ReconciliationTransaction>]>([
    ["description", { description: "שולחן לדוגמה" }],
    ["date", { date: "2026-11-17" }],
    ["charged amount", { chargedAmount: -87 }],
    ["installment number", { installmentNumber: 4 }],
    ["installment total", { installmentTotal: 12 }],
  ])("never pairs rows whose %s differs", (_field, overrides) => {
    expect(
      detectReissuedCardPair([installment("a", "card-1"), installment("b", "card-2", overrides)]),
    ).toEqual([]);
  });

  it("never pairs rows that are not installments", () => {
    const plain = { installmentNumber: null, installmentTotal: null };
    expect(
      detectReissuedCardPair([
        installment("a", "card-1", plain),
        installment("b", "card-2", plain),
      ]),
    ).toEqual([]);
  });

  it("never pairs a pending row", () => {
    expect(
      detectReissuedCardPair([
        installment("a", "card-1"),
        installment("b", "card-2", { status: "pending" }),
      ]),
    ).toEqual([]);
  });

  it.each(["settlement_lump", "transfer_pair", "reissued_card_pair"] as const)(
    "leaves a row held as a %s alone",
    (role) => {
      expect(
        detectReissuedCardPair([
          installment("a", "card-1", {
            reconciliationGroupId: "group-1",
            reconciliationRole: role,
          }),
          installment("b", "card-2"),
        ]),
      ).toEqual([]);
    },
  );

  it("takes a row a card-bill group holds as a detail, so a pair P1 reached first still surfaces", () => {
    const oldCard = installment("old", "card-old", {
      reconciliationGroupId: "bill-old",
      reconciliationRole: "settlement_detail",
    });
    const newCard = installment("new", "card-new", {
      reconciliationGroupId: "bill-new",
      reconciliationRole: "settlement_detail",
    });

    expect(detectReissuedCardPair([oldCard, newCard])).toEqual([
      { kind: "reissued_card", sides: [oldCard, newCard], confidence: 0.9 },
    ]);
  });

  it("never re-proposes a rejected pair", () => {
    expect(
      detectReissuedCardPair(
        [installment("a", "card-1"), installment("b", "card-2")],
        toRejectedPairs([["b", "a"]]),
      ),
    ).toEqual([]);
  });

  it("queues nothing when a row could pair with more than one other", () => {
    expect(
      detectReissuedCardPair([
        installment("a", "card-1"),
        installment("b", "card-2"),
        installment("c", "card-4"),
      ]),
    ).toEqual([]);
  });

  it("queues nothing when two identical plans were bought on both cards", () => {
    expect(
      detectReissuedCardPair([
        installment("a1", "card-old"),
        installment("a2", "card-old"),
        installment("b1", "card-new"),
        installment("b2", "card-new"),
      ]),
    ).toEqual([]);
  });

  it("still pairs once a competing row has been rejected against one side", () => {
    const rows = [
      installment("a", "card-1"),
      installment("b", "card-2"),
      installment("c", "card-4"),
    ];
    const rejected = toRejectedPairs([
      ["a", "c"],
      ["b", "c"],
    ]);

    expect(detectReissuedCardPair(rows, rejected)).toEqual([
      { kind: "reissued_card", sides: [rows[0], rows[1]], confidence: 0.9 },
    ]);
  });
});
