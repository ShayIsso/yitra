import { describe, it, expect } from "vitest";
import { goalPaceView } from "@/components/home/sections/goal-pace";

describe("goalPaceView", () => {
  it("puts a muted line naming the month it waits on in place of a withheld verdict", () => {
    expect(goalPaceView("withheld", "2026-09")).toEqual({
      kind: "withheld",
      line: "הקצב יחושב אחרי סנכרון סוף ספטמבר",
    });
  });

  it("names December when January's verdict waits on it", () => {
    expect(goalPaceView("withheld", "2026-12")).toMatchObject({
      line: "הקצב יחושב אחרי סנכרון סוף דצמבר",
    });
  });

  it("marks only behind-pace as behind", () => {
    expect(goalPaceView("behind-pace", "2026-09")).toEqual({
      kind: "verdict",
      label: "מאחורי הקצב",
      behind: true,
    });
    expect(goalPaceView("ahead-or-on-pace", "2026-09")).toEqual({
      kind: "verdict",
      label: "בקצב או לפני הקצב",
      behind: false,
    });
    expect(goalPaceView("no-deadline", "2026-09")).toEqual({
      kind: "verdict",
      label: "ללא יעד זמן",
      behind: false,
    });
  });
});
