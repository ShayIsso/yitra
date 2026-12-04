import { describe, it, expect } from "vitest";
import { closedNote, type ClosedOutlook } from "@/components/home/outlook-view";

const SEPTEMBER = { year: 2026, month: 9 };

// All figures invented.
function closed(over: Partial<ClosedOutlook> = {}): ClosedOutlook {
  return {
    state: "closed",
    income: 12000,
    expenses: 9000,
    net: 3000,
    target: null,
    overBy: null,
    asOf: "2026-10-02T06:00:00.000Z",
    stale: false,
    mayBeIncomplete: false,
    ...over,
  };
}

describe("closedNote", () => {
  it("says nothing once every institution has synced past the month", () => {
    expect(closedNote(closed(), SEPTEMBER)).toBeNull();
  });

  it("warns that the month's last days may be missing", () => {
    const note = closedNote(
      closed({ mayBeIncomplete: true, asOf: "2026-09-27T07:00:00.000Z" }),
      SEPTEMBER,
    );
    expect(note).toBe("ייתכן שחסרות תנועות מסוף ספטמבר");
  });

  it("warns that any of the month may be missing when the last sync predates it", () => {
    const note = closedNote(
      closed({ mayBeIncomplete: true, asOf: "2026-08-27T07:00:00.000Z" }),
      SEPTEMBER,
    );
    expect(note).toBe("ייתכן שחסרות תנועות מספטמבר");
  });

  it("reads the sync on the Israel day: 00:30 on the 1st is already inside the month", () => {
    const note = closedNote(
      closed({ mayBeIncomplete: true, asOf: "2026-08-31T21:30:00.000Z" }),
      SEPTEMBER,
    );
    expect(note).toBe("ייתכן שחסרות תנועות מסוף ספטמבר");
  });
});
