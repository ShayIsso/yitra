import { describe, it, expect } from "vitest";
import { sheetDismissal } from "../sheet-dismissal";

describe("sheetDismissal", () => {
  it("closes without a save when the description was not touched", () => {
    expect(sheetDismissal({ draft: "חשמל לדוגמה", stored: "חשמל לדוגמה", saving: false })).toEqual({
      kind: "close",
    });
  });

  it("saves a changed description, trimmed, before closing", () => {
    expect(sheetDismissal({ draft: "  דירה לדוגמה ", stored: null, saving: false })).toEqual({
      kind: "save",
      customDescription: "דירה לדוגמה",
    });
  });

  it("saves an empty custom description when the field is cleared, restoring the bank's text", () => {
    expect(sheetDismissal({ draft: "", stored: "חשמל לדוגמה", saving: false })).toEqual({
      kind: "save",
      customDescription: null,
    });
  });

  it("treats spaces typed into an empty field as no change", () => {
    expect(sheetDismissal({ draft: "   ", stored: null, saving: false })).toEqual({
      kind: "close",
    });
  });

  it("does not resave an untouched description that was stored with surrounding spaces", () => {
    expect(
      sheetDismissal({ draft: " חשמל לדוגמה ", stored: " חשמל לדוגמה ", saving: false }),
    ).toEqual({ kind: "close" });
  });

  it("waits on a save already running instead of sending a second one", () => {
    expect(sheetDismissal({ draft: "דירה לדוגמה", stored: null, saving: true })).toEqual({
      kind: "wait",
    });
  });

  it("waits on a running save even when the field now matches what is stored", () => {
    expect(sheetDismissal({ draft: "", stored: null, saving: true })).toEqual({ kind: "wait" });
  });

  it("treats a stored empty string as no custom description", () => {
    expect(sheetDismissal({ draft: "", stored: "", saving: false })).toEqual({ kind: "close" });
  });
});
