import { describe, it, expect, vi } from "vitest";
import {
  computeChargedDebit,
  type CardDebitRow,
  projectAccountBalances,
  type NextDebitTransaction,
  type ReportedAccountBalance,
} from "../index";
import type { BankType } from "@/lib/bank-registry";
import {
  HYPOTHETICAL_BANK,
  HYPOTHETICAL_CARD,
  HYPOTHETICAL_PREPAID,
  UNREGISTERED,
} from "@/lib/bank-registry/__tests__/hypothetical-institutions";

vi.mock("@/lib/bank-registry", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/bank-registry")>();
  const { withHypotheticalInstitutions } =
    await import("@/lib/bank-registry/__tests__/hypothetical-institutions");
  return { ...actual, bankKindOf: withHypotheticalInstitutions(actual.bankKindOf) };
});

const TODAY = "2026-07-13";

function account(id: string, bankType: BankType, balance: number | null): ReportedAccountBalance {
  return { id, accountNumber: `acct-${id}`, balance, bankType, displayName: `account ${id}` };
}

const UPCOMING: ReadonlyMap<string, NextDebitTransaction[]> = new Map([
  [
    "a1",
    [
      { processedDate: "2026-08-02", chargedAmount: -120 },
      { processedDate: "2026-08-02", chargedAmount: -80 },
    ],
  ],
  ["a2", [{ processedDate: "2026-07-20", chargedAmount: -45 }]],
  ["a3", [{ processedDate: "2026-07-25", chargedAmount: -60 }]],
]);

describe("projectAccountBalances — registered institutions", () => {
  it("substitutes the next-debit estimate for both card issuers and keeps the bank's reported balance", () => {
    const projected = projectAccountBalances(
      [account("a1", "max", 4321), account("a2", "visaCal", null), account("a3", "discount", 987)],
      UPCOMING,
      TODAY,
    );

    expect(projected).toEqual([
      {
        id: "a1",
        accountNumber: "acct-a1",
        balance: -200,
        bankType: "max",
        displayName: "account a1",
        nextDebitDate: "2026-08-02",
      },
      {
        id: "a2",
        accountNumber: "acct-a2",
        balance: -45,
        bankType: "visaCal",
        displayName: "account a2",
        nextDebitDate: "2026-07-20",
      },
      {
        id: "a3",
        accountNumber: "acct-a3",
        balance: 987,
        bankType: "discount",
        displayName: "account a3",
        nextDebitDate: null,
      },
    ]);
  });

  it("keeps the reported balance of a registered prepaid institution", () => {
    const [projected] = projectAccountBalances(
      [account("a1", "beyahadBishvilha", 250)],
      UPCOMING,
      TODAY,
    );

    expect(projected.balance).toBe(250);
    expect(projected.nextDebitDate).toBeNull();
  });

  it("emits only the account-balance fields, whatever else the input row carries", () => {
    const row = { ...account("a3", "discount", 987), internalNote: "not-for-the-client" };

    const [projected] = projectAccountBalances([row], UPCOMING, TODAY);

    expect(Object.keys(projected)).toEqual([
      "id",
      "accountNumber",
      "balance",
      "bankType",
      "displayName",
      "nextDebitDate",
    ]);
  });
});

describe("projectAccountBalances — an institution added to the registry", () => {
  it("replaces the reported balance of an account at a new card institution", () => {
    const [projected] = projectAccountBalances(
      [account("a1", HYPOTHETICAL_CARD, 4321)],
      UPCOMING,
      TODAY,
    );

    expect(projected.balance).toBe(-200);
    expect(projected.nextDebitDate).toBe("2026-08-02");
  });

  it("estimates zero with no hint date for a new card institution's account with nothing upcoming", () => {
    const [projected] = projectAccountBalances(
      [account("a9", HYPOTHETICAL_CARD, 4321)],
      UPCOMING,
      TODAY,
    );

    expect(projected.balance).toBe(0);
    expect(projected.nextDebitDate).toBeNull();
  });

  it("keeps the reported balance of an account at a new bank institution", () => {
    const [projected] = projectAccountBalances(
      [account("a1", HYPOTHETICAL_BANK, 4321)],
      UPCOMING,
      TODAY,
    );

    expect(projected.balance).toBe(4321);
    expect(projected.nextDebitDate).toBeNull();
  });

  it("keeps the reported balance of an account at a new prepaid institution, however much is upcoming", () => {
    const [projected] = projectAccountBalances(
      [account("a1", HYPOTHETICAL_PREPAID, 4321)],
      UPCOMING,
      TODAY,
    );

    expect(projected.balance).toBe(4321);
    expect(projected.nextDebitDate).toBeNull();
  });

  it("keeps the reported balance of an account at an institution of unknown kind", () => {
    const [projected] = projectAccountBalances(
      [account("a1", UNREGISTERED, 4321)],
      UPCOMING,
      TODAY,
    );

    expect(projected.balance).toBe(4321);
    expect(projected.nextDebitDate).toBeNull();
  });
});

describe("a card bill charged on a day no sync covers (#419)", () => {
  const BILL: CardDebitRow[] = [
    { processedDate: "2026-12-06", chargedAmount: -1000, status: "completed" },
    { processedDate: "2026-12-06", chargedAmount: -500, status: "completed" },
  ];

  it("claims the bill once its debit date has passed after the data day", () => {
    expect(computeChargedDebit(BILL, "2026-12-09", "2026-12-02")).toEqual({
      date: "2026-12-06",
      amount: 1500,
    });
  });

  it("stops claiming it once a sync covers the date, the day itself included", () => {
    expect(computeChargedDebit(BILL, "2026-12-09", "2026-12-06")).toBeNull();
    expect(computeChargedDebit(BILL, "2026-12-09", "2026-12-08")).toBeNull();
  });

  it("claims nothing before the date passes, or with no data day", () => {
    expect(computeChargedDebit(BILL, "2026-12-05", "2026-12-02")).toBeNull();
    expect(computeChargedDebit(BILL, "2026-12-09", null)).toBeNull();
  });

  it("picks the debit date with the largest bill and ignores one that credits money", () => {
    const rows: CardDebitRow[] = [
      { processedDate: "2026-12-04", chargedAmount: -200, status: "completed" },
      { processedDate: "2026-12-06", chargedAmount: -700, status: "completed" },
      { processedDate: "2026-12-08", chargedAmount: 900, status: "completed" },
    ];
    expect(computeChargedDebit(rows, "2026-12-09", "2026-12-02")).toEqual({
      date: "2026-12-06",
      amount: 700,
    });
  });

  it("puts it beside the unchanged next-debit estimate on a card account only", () => {
    const upcoming = new Map<string, CardDebitRow[]>([
      ["a1", [...BILL, { processedDate: "2027-01-06", chargedAmount: -300, status: "pending" }]],
      ["a3", BILL],
    ]);
    const [card, bank] = projectAccountBalances(
      [account("a1", "max", null), account("a3", "discount", 8300)],
      upcoming,
      "2026-12-09",
      "2026-12-02",
    );
    expect(card).toMatchObject({
      balance: -300,
      nextDebitDate: "2027-01-06",
      chargedDebit: { date: "2026-12-06", amount: 1500 },
    });
    expect(bank.balance).toBe(8300);
    expect(bank).not.toHaveProperty("chargedDebit");
  });

  it("is as on main once a sync covers the date", () => {
    const [card] = projectAccountBalances(
      [account("a1", "max", null)],
      new Map([["a1", BILL]]),
      "2026-12-09",
      "2026-12-08",
    );
    expect(card).not.toHaveProperty("chargedDebit");
    expect(card.balance).toBe(0);
  });

  it("never takes a pending purchase for the bill, however large and late", () => {
    const rows: CardDebitRow[] = [
      ...BILL,
      { processedDate: "2026-12-08", chargedAmount: -2000, status: "pending" },
    ];
    expect(computeChargedDebit(rows, "2026-12-09", "2026-12-02")).toEqual({
      date: "2026-12-06",
      amount: 1500,
    });
  });

  it("claims no bill from a pending row alone in the window", () => {
    const rows: CardDebitRow[] = [
      { processedDate: "2026-12-08", chargedAmount: -2000, status: "pending" },
    ];
    expect(computeChargedDebit(rows, "2026-12-09", "2026-12-02")).toBeNull();
  });

  it("estimates the next debit from a future-dated pending row as before", () => {
    const [card] = projectAccountBalances(
      [account("a1", "max", null)],
      new Map([["a1", [{ processedDate: "2026-12-16", chargedAmount: -250, status: "pending" }]]]),
      "2026-12-09",
      "2026-12-02",
    );
    expect(card).toMatchObject({ balance: -250, nextDebitDate: "2026-12-16" });
    expect(card).not.toHaveProperty("chargedDebit");
  });
});
