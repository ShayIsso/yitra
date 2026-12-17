import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/reconciliation/inbox-store", () => ({ drizzleInboxStore: {} }));
vi.mock("@/lib/reconciliation/inbox-ops", () => ({
  approveGroup: vi.fn(),
  approveGroups: vi.fn(),
  rejectGroup: vi.fn(),
  rejectGroups: vi.fn(),
  undoTransaction: vi.fn(),
}));

import { revalidatePath } from "next/cache";
import { approveGroup } from "@/lib/reconciliation/inbox-ops";
import { drizzleInboxStore } from "@/lib/reconciliation/inbox-store";
import { approveReconciliationAction } from "@/app/actions/reconciliation";

const GROUP_ID = "5b1c2d3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e";
const KEPT_ID = "7d2e3f4a-5b6c-4d7e-8f9a-0b1c2d3e4f5a";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("approveReconciliationAction", () => {
  it("passes the kept row the inbox card named on to the approval", async () => {
    vi.mocked(approveGroup).mockResolvedValue({});

    expect(await approveReconciliationAction({ groupId: GROUP_ID, keptTxnId: KEPT_ID })).toEqual({
      approved: true,
    });
    expect(approveGroup).toHaveBeenCalledWith(GROUP_ID, drizzleInboxStore, KEPT_ID);
  });

  it("approves a group sent with no kept row", async () => {
    vi.mocked(approveGroup).mockResolvedValue({});

    await approveReconciliationAction({ groupId: GROUP_ID });

    expect(approveGroup).toHaveBeenCalledWith(GROUP_ID, drizzleInboxStore, undefined);
  });

  it("refuses a kept row that is not a transaction id, before the approval runs", async () => {
    const result = await approveReconciliationAction({ groupId: GROUP_ID, keptTxnId: "old" });

    expect(result.error).toBeDefined();
    expect(approveGroup).not.toHaveBeenCalled();
  });

  it("tells the inbox when the kept row changed, and revalidates nothing", async () => {
    vi.mocked(approveGroup).mockResolvedValue({ error: "changed", keptChanged: true });

    expect(await approveReconciliationAction({ groupId: GROUP_ID, keptTxnId: KEPT_ID })).toEqual({
      error: "changed",
      keptChanged: true,
    });
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});
