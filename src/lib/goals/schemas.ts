import { z } from "zod";
import { toAgorot } from "@/lib/analytics/agorot";
import {
  YEAR_MONTH_PATTERN,
  cumulativeTargetFromMonthly,
  monthsBetween,
  parseYearMonth,
} from "./months";

const YEAR_MONTH_MESSAGE = "פורמט חודש לא תקין (חודש/שנה)";
const yearMonthSchema = z.string().regex(YEAR_MONTH_PATTERN, YEAR_MONTH_MESSAGE);

const TARGET_NOT_ABOVE_OPENING_MESSAGE = "סכום היעד חייב להיות גבוה מסכום הפתיחה";
const MONTHLY_NOT_ABOVE_OPENING_MESSAGE = "הסכום לחודש חייב להעלות את היעד מעל סכום הפתיחה";

const sharedFields = {
  name: z.string().trim().min(1, "שם חובה"),
  startMonth: yearMonthSchema,
  openingAmount: z
    .number({ message: "סכום פתיחה חייב להיות מספר" })
    .min(0, "סכום פתיחה לא יכול להיות שלילי"),
};

const cumulativeEntry = z.object({
  mode: z.literal("cumulative"),
  ...sharedFields,
  targetAmount: z
    .number({ message: "סכום היעד חייב להיות מספר" })
    .positive("סכום היעד חייב להיות חיובי"),
  targetMonth: yearMonthSchema.nullable(),
});

const monthlyEntry = z.object({
  mode: z.literal("monthly"),
  ...sharedFields,
  monthlyAmount: z
    .number({ message: "סכום חודשי חייב להיות מספר" })
    .positive("סכום חודשי חייב להיות חיובי"),
  // A deadline is what gives per-month phrasing a span to spread across
  // (cumulativeTargetFromMonthly requires a target month); open-ended
  // per-month goals aren't representable, so the cumulative mode is used instead.
  targetMonth: yearMonthSchema,
});

type GoalEntry = z.infer<typeof cumulativeEntry> | z.infer<typeof monthlyEntry>;

/**
 * The opening and cumulative target an entry stores. Both entry modes resolve
 * to the single cumulative `GoalWriteData` shape (CONTEXT.md "savings goal"):
 * "monthly" is per-month phrasing sugar ("₪X לחודש עד תאריך") whose target is
 * derived by the goals module's pure `cumulativeTargetFromMonthly`, so storage
 * only ever sees one goal kind.
 *
 * Both are rounded to agorot here, once, and written as rounded: the columns
 * are decimal(12,2), and Postgres rounds a longer decimal string half away from
 * zero where float `× 100` may not (1000.005), so the target-above-opening
 * check must judge exactly the numbers the store receives (#402).
 */
export function storedGoalAmounts(entry: GoalEntry): {
  openingAmount: number;
  targetAmount: number;
} {
  const openingAmount = toAgorot(entry.openingAmount);
  const targetAmount =
    entry.mode === "cumulative"
      ? entry.targetAmount
      : cumulativeTargetFromMonthly(
          openingAmount,
          entry.monthlyAmount,
          parseYearMonth(entry.startMonth),
          parseYearMonth(entry.targetMonth),
        );
  return { openingAmount, targetAmount: toAgorot(targetAmount) };
}

/** Where each entry mode's refusal shows: beside the amount the user typed. */
const NOT_ABOVE_OPENING = {
  cumulative: { field: "targetAmount", message: TARGET_NOT_ABOVE_OPENING_MESSAGE },
  monthly: { field: "monthlyAmount", message: MONTHLY_NOT_ABOVE_OPENING_MESSAGE },
} as const;

/**
 * The target a goal stores must be above its opening, both in agorot as stored
 * (CONTEXT.md "savings goal", #402). Zod still runs this check after a field's own continuable
 * issue (a malformed month, a non-positive amount); that issue names the
 * cause, so a field this check reads that has already failed leaves it alone.
 * So does a per-month entry whose target month is before its start: it derives
 * no span, and the store's target-month refusal names that cause.
 */
function refuseTargetNotAboveOpening(entry: GoalEntry, ctx: z.RefinementCtx): void {
  const { field, message } = NOT_ABOVE_OPENING[entry.mode];
  const read = new Set<PropertyKey>([field, "openingAmount", "startMonth", "targetMonth"]);
  if (ctx.issues.some((issue) => read.has(issue.path?.[0] ?? ""))) return;
  if (
    entry.mode === "monthly" &&
    monthsBetween(parseYearMonth(entry.startMonth), parseYearMonth(entry.targetMonth)) < 0
  ) {
    return;
  }
  const { openingAmount, targetAmount } = storedGoalAmounts(entry);
  if (targetAmount > openingAmount) return;
  ctx.addIssue({ code: "custom", path: [field], message });
}

export const createGoalFormSchema = z
  .discriminatedUnion("mode", [cumulativeEntry, monthlyEntry])
  .superRefine(refuseTargetNotAboveOpening);

export type GoalFormValues = z.infer<typeof createGoalFormSchema>;

export const goalIdSchema = z.object({
  id: z.string().uuid("מזהה יעד לא תקין"),
});

export const reorderGoalSchema = z.object({
  id: z.string().uuid("מזהה יעד לא תקין"),
  direction: z.enum(["up", "down"]),
});

export type ReorderGoalValues = z.infer<typeof reorderGoalSchema>;

/** Tracking-since month for the shared savings pool; null clears the baseline. */
export const trackingSinceSchema = z.object({
  month: yearMonthSchema.nullable(),
});

export type TrackingSinceValues = z.infer<typeof trackingSinceSchema>;

export const updateGoalFormSchema = z
  .discriminatedUnion("mode", [
    cumulativeEntry.extend(goalIdSchema.shape),
    monthlyEntry.extend(goalIdSchema.shape),
  ])
  .superRefine(refuseTargetNotAboveOpening);

export type UpdateGoalFormValues = z.infer<typeof updateGoalFormSchema>;
