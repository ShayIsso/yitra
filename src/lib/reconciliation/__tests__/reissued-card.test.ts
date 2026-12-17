import { describe, it, expect } from "vitest";
import { isReissuedCardPair, keptReissuedCardSide, type ReissuedCardSide } from "../reissued-card";

function side(id: string, overrides: Partial<ReissuedCardSide> = {}): ReissuedCardSide {
  return {
    id,
    bankAccountId: `account-${id}`,
    laterInstallment: false,
    accountEarliest: "2026-01-01",
    ...overrides,
  };
}

describe("which row of a re-issued card pair stays", () => {
  it("keeps the row on the account that goes on receiving the plan's later installments", () => {
    const receiving = side("receiving", { laterInstallment: true, accountEarliest: "2025-12-01" });
    const other = side("other", { accountEarliest: "2026-11-01" });

    expect(keptReissuedCardSide(receiving, other)).toBe(receiving);
    expect(keptReissuedCardSide(other, receiving)).toBe(receiving);
  });

  it("keeps the newer account's row when neither account holds a later installment", () => {
    const oldCard = side("old", { accountEarliest: "2025-12-01" });
    const newCard = side("new", { accountEarliest: "2026-11-01" });

    expect(keptReissuedCardSide(oldCard, newCard)).toBe(newCard);
    expect(keptReissuedCardSide(newCard, oldCard)).toBe(newCard);
  });

  it("keeps the newer account's row when both accounts hold a later installment", () => {
    const oldCard = side("old", { laterInstallment: true, accountEarliest: "2025-12-01" });
    const newCard = side("new", { laterInstallment: true, accountEarliest: "2026-11-01" });

    expect(keptReissuedCardSide(oldCard, newCard)).toBe(newCard);
  });

  it("answers the same whichever order the rows are read in when nothing tells them apart", () => {
    const a = side("a", { bankAccountId: "account-1" });
    const b = side("b", { bankAccountId: "account-2" });

    expect(keptReissuedCardSide(a, b)).toBe(keptReissuedCardSide(b, a));
  });
});

describe("isReissuedCardPair", () => {
  it("is a group of reissued_card_pair rows, one left included", () => {
    const pair = { reconciliationRole: "reissued_card_pair" };
    expect(isReissuedCardPair([pair, pair])).toBe(true);
    expect(isReissuedCardPair([pair])).toBe(true);
    expect(isReissuedCardPair([])).toBe(false);
    expect(isReissuedCardPair([pair, { reconciliationRole: "transfer_pair" }])).toBe(false);
  });
});
