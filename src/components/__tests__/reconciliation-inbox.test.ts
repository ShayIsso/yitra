import { describe, it, expect, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  ReconciliationInbox,
  ReconciliationInboxSkeleton,
} from "@/components/reconciliation-inbox";
import type { PendingGroup, PendingMember } from "@/components/reconciliation-group-view";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => undefined }),
}));

vi.mock("@/app/actions/reconciliation", () => ({
  approveReconciliationAction: vi.fn(),
  rejectReconciliationAction: vi.fn(),
  approveReconciliationsAction: vi.fn(),
  rejectReconciliationsAction: vi.fn(),
}));

function suspected(groupId: string, chargedAmount: number): PendingGroup {
  const row: PendingMember = {
    id: `tx-${groupId}`,
    bankType: "discount",
    accountNumber: "1111",
    credentialDisplayName: "Synthetic account",
    date: "2026-03-10",
    description: chargedAmount > 0 ? 'העברה מחברה לדוגמה בע"מ' : "העברה לחשבון שלי",
    chargedAmount,
    categoryName: null,
    categorySource: null,
    reconciliationRole: "transfer_pair",
    reissuedCardKept: null,
  };
  return { groupId, confidence: 0.5, members: [row] };
}

const render = (groups: PendingGroup[]) =>
  renderToStaticMarkup(createElement(ReconciliationInbox, { groups }));

describe("the inbox's bulk toolbar", () => {
  it("is not offered when every pending group is an incoming suspected transfer", () => {
    const html = render([suspected("a", 12000), suspected("b", 9000)]);

    expect(html).not.toContain("בחר הכל");
    expect(html).not.toContain("אשר נבחרים");
  });

  it("is not offered when only re-issued card pairs are queued, and each card says why", () => {
    const card = (id: string, accountNumber: string, kept: boolean): PendingMember => ({
      ...suspected(id, -88).members[0],
      bankType: "max",
      accountNumber,
      description: "ספה לדוגמה",
      date: "2026-11-18",
      reconciliationRole: "reissued_card_pair",
      reissuedCardKept: kept,
    });
    const pair: PendingGroup = {
      groupId: "pair",
      confidence: 0.9,
      members: [card("old", "0001", false), card("new", "0002", true)],
    };

    const html = render([pair]);

    expect(html).not.toContain("בחר הכל");
    expect(html).not.toContain("אשר נבחרים");
    expect(html).not.toContain('aria-label="בחר קבוצה"');
    expect(html).toContain("תשלום שנרשם בשני כרטיסים מאשרים בנפרד, לא בבחירה מרובה.");
    expect(html).toContain("קבוצה אחת ממתינה לאישור");
  });

  it("is offered once any group can be bulk-approved", () => {
    const html = render([suspected("a", 12000), suspected("b", -800)]);

    expect(html).toContain("בחר הכל");
    expect(html).toContain("אשר נבחרים");
  });
});

describe("a card-bill group left with only its lump", () => {
  it("renders as a plain group with the bill's row and both decisions", () => {
    const lump: PendingMember = {
      ...suspected("bill", -88).members[0],
      description: "חיוב כרטיס",
      date: "2026-11-27",
      reconciliationRole: "settlement_lump",
    };

    const html = render([{ groupId: "bill", confidence: 0.85, members: [lump] }]);

    expect(html).toContain("קבוצת תנועות");
    expect(html).toContain("חיוב כרטיס");
    expect(html).toContain("אשר");
    expect(html).toContain("דחה");
  });
});

describe("the inbox's loading skeleton", () => {
  it("keeps the page heading and announces that the inbox is loading", () => {
    const html = renderToStaticMarkup(createElement(ReconciliationInboxSkeleton));

    expect(html).toMatch(/<h1[^>]*>תיבת ההתאמות<\/h1>/);
    expect(html).toContain('aria-busy="true"');
    expect(html).toMatch(/role="status"[^>]*>טוען את תיבת ההתאמות</);
  });
});
