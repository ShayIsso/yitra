import { describe, it, expect } from "vitest";
import { goalPaceView } from "@/components/home/sections/goal-pace";

const SEPTEMBER = { year: 2026, month: 9 };

describe("goalPaceView", () => {
  it("puts a muted line naming the month it waits on in place of a withheld verdict", () => {
    expect(goalPaceView("withheld", SEPTEMBER)).toEqual({
      kind: "withheld",
      line: "הקצב יחושב אחרי סנכרון סוף ספטמבר",
    });
  });

  it("names December when January's verdict waits on it", () => {
    expect(goalPaceView("withheld", { year: 2026, month: 12 })).toMatchObject({
      line: "הקצב יחושב אחרי סנכרון סוף דצמבר",
    });
  });

  it("says a goal its opening covers is reached, in place of any pace verdict", () => {
    expect(goalPaceView("reached", SEPTEMBER)).toEqual({ kind: "reached", label: "הושג" });
  });

  it("marks only behind-pace as behind", () => {
    expect(goalPaceView("behind-pace", SEPTEMBER)).toEqual({
      kind: "verdict",
      label: "מאחורי הקצב",
      behind: true,
    });
    expect(goalPaceView("ahead-or-on-pace", SEPTEMBER)).toEqual({
      kind: "verdict",
      label: "בקצב או לפני הקצב",
      behind: false,
    });
    expect(goalPaceView("no-deadline", SEPTEMBER)).toEqual({
      kind: "verdict",
      label: "ללא יעד זמן",
      behind: false,
    });
  });
});
