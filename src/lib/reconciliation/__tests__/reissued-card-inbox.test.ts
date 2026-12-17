import { describe, it, expect } from "vitest";
import {
  approveGroup,
  approveGroups,
  rejectGroup,
  REISSUED_CARD_INCOMPLETE,
  REISSUED_CARD_KEPT_CHANGED,
  REISSUED_CARD_KEPT_NOT_COUNTED,
  REISSUED_CARD_NO_TRANSFER_CATEGORY,
  REISSUED_CARD_UNDO_WAITING,
  undoTransaction,
  type InboxStore,
  type InboxTransaction,
  type ReleaseIntent,
  type TransferFlip,
} from "../inbox-ops";
import type { RejectedPair } from "../rejected-pairs";
import type { ReissuedCardSide } from "../reissued-card";
import type { CategoryType } from "../types";

const TRANSFER_CATEGORY = "cat-transfer";
const FURNITURE = "cat-furniture";
const IGNORED = "cat-ignored";
const CATEGORY_TYPES = {
  [TRANSFER_CATEGORY]: "transfer",
  [FURNITURE]: "expense",
  [IGNORED]: "ignore",
} as const;

function pairRow(id: string, bankAccountId: string, overrides: Partial<InboxTransaction> = {}) {
  return {
    id,
    bankAccountId,
    bankType: "max",
    date: "2026-11-18",
    description: "ספה לדוגמה",
    chargedAmount: -88,
    categoryId: FURNITURE,
    categorySource: "ai",
    reconciliationGroupId: "pair",
    reconciliationRole: "reissued_card_pair",
    reconciliationConfidence: 0.9,
    reconciliationConfirmedAt: null,
    createdAt: new Date("2026-11-18T08:00:00Z"),
    ...overrides,
  } satisfies InboxTransaction;
}

function storeOf(
  members: InboxTransaction[],
  sides: ReissuedCardSide[],
  {
    transferCategory = true,
    transferType = "transfer",
  }: { transferCategory?: boolean; transferType?: CategoryType } = {},
) {
  const confirmed: TransferFlip[][] = [];
  const released: { txnIds: string[]; rejections: RejectedPair[] }[] = [];
  const recorded: RejectedPair[] = [];
  const categoryWrites: { id: string; intent: ReleaseIntent }[] = [];
  const store: InboxStore = {
    getGroupMembers: async () => members,
    getGroupMembersByIds: async () => new Map(),
    confirmGroup: async (_groupId, _now, flips, release) => {
      confirmed.push(flips);
      if (release) released.push(release);
    },
    clearGroup: async (_ids, rejections = []) => {
      recorded.push(...rejections);
    },
    clearRows: async (_ids, rejections = []) => {
      recorded.push(...rejections);
    },
    setCategory: async (id, _categoryId, intent) => {
      categoryWrites.push({ id, intent });
    },
    getCategoryIdByName: async (name) =>
      transferCategory && name === "העברה פנימית" ? TRANSFER_CATEGORY : null,
    getRulesOrderedByPriority: async () => [],
    getReissuedCardSides: async (ids) => sides.filter((s) => ids.includes(s.id)),
    getCategoryType: async (id) =>
      id === TRANSFER_CATEGORY
        ? transferType
        : (CATEGORY_TYPES[id as keyof typeof CATEGORY_TYPES] ?? null),
  };
  return { store, confirmed, released, recorded, categoryWrites };
}

const oldCard = pairRow("old", "card-old");
const newCard = pairRow("new", "card-new");

function side(id: string, bankAccountId: string, overrides: Partial<ReissuedCardSide> = {}) {
  return {
    id,
    bankAccountId,
    laterInstallment: false,
    accountEarliest: "2025-12-01",
    ...overrides,
  };
}

describe("approving a re-issued card pair", () => {
  it("flips the old card's row to an internal transfer, whatever its source, and keeps the new card's", async () => {
    const userCategorized = { ...oldCard, categorySource: "user" as const };
    const { store, confirmed } = storeOf(
      [userCategorized, newCard],
      [side("old", "card-old"), side("new", "card-new", { accountEarliest: "2026-11-01" })],
    );

    expect(await approveGroup("pair", store)).toEqual({});

    expect(confirmed).toEqual([
      [
        {
          txnId: "old",
          categoryId: TRANSFER_CATEGORY,
          categorySource: "user",
          keepUserCategory: false,
        },
      ],
    ]);
  });

  it("keeps the row on the account that holds the plan's later installments, even the older one", async () => {
    const { store, confirmed } = storeOf(
      [oldCard, newCard],
      [
        side("old", "card-old", { laterInstallment: true }),
        side("new", "card-new", { accountEarliest: "2026-11-01" }),
      ],
    );

    await approveGroup("pair", store);

    expect(confirmed[0].map((f) => f.txnId)).toEqual(["new"]);
  });

  it("takes the kept row out of the group and records the pair, in the same confirmation", async () => {
    const { store, released } = storeOf(
      [oldCard, newCard],
      [side("old", "card-old"), side("new", "card-new", { accountEarliest: "2026-11-01" })],
    );

    await approveGroup("pair", store);

    expect(released).toEqual([{ txnIds: ["new"], rejections: [["new", "old"]] }]);
  });
});

describe("approving the kept row the inbox card named", () => {
  const sides = [
    side("old", "card-old"),
    side("new", "card-new", { accountEarliest: "2026-11-01" }),
  ];

  it("goes through while the card named the row approval keeps", async () => {
    const { store, confirmed } = storeOf([oldCard, newCard], sides);

    expect(await approveGroup("pair", store, "new")).toEqual({});
    expect(confirmed[0].map((f) => f.txnId)).toEqual(["old"]);
  });

  it("is refused, flipping nothing, once a sync made the other card the one that stays", async () => {
    const { store, confirmed } = storeOf([oldCard, newCard], sides);

    expect(await approveGroup("pair", store, "old")).toEqual({
      error: REISSUED_CARD_KEPT_CHANGED,
      keptChanged: true,
    });
    expect(confirmed).toEqual([]);
  });
});

describe("bulk approval", () => {
  it("skips a re-issued card pair: the owner confirms each one by itself", async () => {
    const { store, confirmed } = storeOf(
      [oldCard, newCard],
      [side("old", "card-old"), side("new", "card-new")],
    );

    expect(await approveGroups(["pair"], store)).toEqual({ skipped: ["pair"] });
    expect(confirmed).toEqual([]);
  });
});

describe("rejecting a re-issued card pair", () => {
  it("records the pair and leaves both rows' categories as they were", async () => {
    const { store, recorded, categoryWrites } = storeOf(
      [oldCard, newCard],
      [side("old", "card-old"), side("new", "card-new")],
    );

    expect(await rejectGroup("pair", store)).toEqual({});

    expect(recorded).toEqual([["old", "new"]]);
    expect(categoryWrites).toEqual([]);
  });
});

describe("an approval that would leave a total wrong is refused, writing nothing", () => {
  const sides = [
    side("old", "card-old"),
    side("new", "card-new", { accountEarliest: "2026-11-01" }),
  ];

  it.each([
    ["uncategorized", { categoryId: null, categorySource: null }],
    ["an internal transfer", { categoryId: TRANSFER_CATEGORY, categorySource: "user" as const }],
    ["ignored", { categoryId: IGNORED, categorySource: "user" as const }],
  ])("when the row that stays is %s, so the charge would count nowhere", async (_, kept) => {
    const { store, confirmed } = storeOf([oldCard, { ...newCard, ...kept }], sides);

    expect(await approveGroup("pair", store)).toEqual({
      error: REISSUED_CARD_KEPT_NOT_COUNTED,
      refused: true,
    });
    expect(confirmed).toEqual([]);
  });

  it("when neither row is categorized", async () => {
    const uncategorized = { categoryId: null, categorySource: null };
    const { store, confirmed } = storeOf(
      [
        { ...oldCard, ...uncategorized },
        { ...newCard, ...uncategorized },
      ],
      sides,
    );

    expect(await approveGroup("pair", store)).toMatchObject({ refused: true });
    expect(confirmed).toEqual([]);
  });

  it("when there is no internal-transfer category to flip the duplicate to", async () => {
    const { store, confirmed } = storeOf([oldCard, newCard], sides, { transferCategory: false });

    expect(await approveGroup("pair", store)).toEqual({
      error: REISSUED_CARD_NO_TRANSFER_CATEGORY,
      refused: true,
    });
    expect(confirmed).toEqual([]);
  });

  it("when the internal-transfer category was re-typed, so the flip would not take the duplicate out", async () => {
    const { store, confirmed } = storeOf([oldCard, newCard], sides, { transferType: "expense" });

    expect(await approveGroup("pair", store)).toEqual({
      error: REISSUED_CARD_NO_TRANSFER_CATEGORY,
      refused: true,
    });
    expect(confirmed).toEqual([]);
  });

  it("goes through when only the duplicate does not count", async () => {
    const { store, confirmed } = storeOf(
      [{ ...oldCard, categoryId: IGNORED, categorySource: "user" }, newCard],
      sides,
    );

    expect(await approveGroup("pair", store)).toEqual({});
    expect(confirmed[0].map((f) => f.txnId)).toEqual(["old"]);
  });
});

describe("a re-issued card pair left with one row", () => {
  const lone = [oldCard];

  it("is not approvable: the only row is never flipped", async () => {
    const { store, confirmed } = storeOf(lone, [side("old", "card-old")]);

    expect(await approveGroup("pair", store)).toEqual({
      error: REISSUED_CARD_INCOMPLETE,
      refused: true,
    });
    expect(confirmed).toEqual([]);
  });

  it("is left out of a bulk approval", async () => {
    const { store, confirmed } = storeOf(lone, [side("old", "card-old")]);

    expect(await approveGroups(["pair"], store)).toEqual({ skipped: ["pair"] });
    expect(confirmed).toEqual([]);
  });

  it("is rejected without re-typing the row", async () => {
    const { store, categoryWrites } = storeOf(lone, [side("old", "card-old")]);

    expect(await rejectGroup("pair", store)).toEqual({});
    expect(categoryWrites).toEqual([]);
  });
});

describe("undoing a row a sync has since taken into a waiting pair", () => {
  it("is refused, writing nothing: a waiting pair is answered in the inbox", async () => {
    const { store, recorded, categoryWrites } = storeOf([oldCard, newCard], []);

    expect(await undoTransaction("old", [oldCard, newCard], store)).toEqual({
      error: REISSUED_CARD_UNDO_WAITING,
    });

    expect(recorded).toEqual([]);
    expect(categoryWrites).toEqual([]);
  });
});

describe("undoing an approved re-issued card pair", () => {
  it("resets no category when approval flipped neither row", async () => {
    const approvedAt = new Date("2026-11-21T08:00:00Z");
    const unflipped = [oldCard, newCard].map((r) => ({
      ...r,
      reconciliationConfirmedAt: approvedAt,
    }));
    const { store, categoryWrites } = storeOf(unflipped, []);

    expect(await undoTransaction("old", unflipped, store)).toEqual({});

    expect(categoryWrites).toEqual([]);
  });

  it("releases the flipped row, the only one left in the group, and records it against itself", async () => {
    const flipped = {
      ...oldCard,
      categoryId: TRANSFER_CATEGORY,
      categorySource: "user" as const,
      reconciliationConfirmedAt: new Date("2026-11-21T08:00:00Z"),
    };
    const { store, recorded, categoryWrites } = storeOf([flipped], []);

    expect(await undoTransaction("old", [flipped], store)).toEqual({});

    expect(categoryWrites).toEqual([{ id: "old", intent: "undo" }]);
    expect(recorded).toEqual([["old", "old"]]);
  });
});
