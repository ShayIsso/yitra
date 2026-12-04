import type { GoalPaceVerdict, YearMonth } from "@/lib/goals";
import { monthName } from "../month";

/**
 * What a goal row says about its pace (CONTEXT.md "savings goal"): the
 * verdict chip, or, while the month the verdict judges is not fully synced, a
 * muted line naming that month in its place (#388). Nothing is judged yet, so
 * the line is neutral, never an attention colour.
 */
export type GoalPaceView =
  | { kind: "verdict"; label: string; behind: boolean }
  | { kind: "withheld"; line: string };

/** `lastEndedMonth` is the ladder's, the month a withheld verdict waits on. */
export function goalPaceView(verdict: GoalPaceVerdict, lastEndedMonth: YearMonth): GoalPaceView {
  switch (verdict) {
    case "ahead-or-on-pace":
      return { kind: "verdict", label: "בקצב או לפני הקצב", behind: false };
    case "behind-pace":
      return { kind: "verdict", label: "מאחורי הקצב", behind: true };
    case "no-deadline":
      return { kind: "verdict", label: "ללא יעד זמן", behind: false };
    case "withheld":
      return { kind: "withheld", line: `הקצב יחושב אחרי סנכרון סוף ${monthName(lastEndedMonth)}` };
  }
}
