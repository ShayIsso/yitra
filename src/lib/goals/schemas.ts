import { z } from "zod";
import { cumulativeTargetFromMonthly, monthsBetween, parseYearMonth } from "./months";

const YEAR_MONTH_MESSAGE = "פורמט חודש לא תקין (חודש/שנה)";
const yearMonthSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, YEAR_MONTH_MESSAGE);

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
 * The cumulative target an entry stores. Both entry modes resolve to the single
 * cumulative `GoalWriteData` shape (CONTEXT.md "savings goal"): "monthly" is
 * per-month phrasing sugar ("₪X לחודש עד תאריך") whose target is derived by the
 * goals module's pure `cumulativeTargetFromMonthly`, so storage only ever sees
 * one goal kind.
 */
export function storedTargetAmount(entry: GoalEntry): number {
  if (entry.mode === "cumulative") return entry.targetAmount;
  return cumulativeTargetFromMonthly(
    entry.openingAmount,
    entry.monthlyAmount,
    parseYearMonth(entry.startMonth),
    parseYearMonth(entry.targetMonth),
  );
}

const isYearMonth = (value: string) => yearMonthSchema.safeParse(value).success;

/**
 * The target a goal stores must be above its opening (CONTEXT.md "savings
 * goal", #402). A per-month entry derives no target from a malformed month
 * (Zod still runs this check after a format issue, which names the cause), nor
 * from a target month before its start: the store's target-month refusal names
 * that cause, so this check leaves both alone.
 */
function refuseTargetNotAboveOpening(entry: GoalEntry, ctx: z.RefinementCtx): void {
  if (entry.mode === "monthly") {
    if (!isYearMonth(entry.startMonth) || !isYearMonth(entry.targetMonth)) return;
    const span = monthsBetween(parseYearMonth(entry.startMonth), parseYearMonth(entry.targetMonth));
    if (span < 0) return;
  }
  if (storedTargetAmount(entry) > entry.openingAmount) return;
  ctx.addIssue(
    entry.mode === "cumulative"
      ? { code: "custom", path: ["targetAmount"], message: TARGET_NOT_ABOVE_OPENING_MESSAGE }
      : { code: "custom", path: ["monthlyAmount"], message: MONTHLY_NOT_ABOVE_OPENING_MESSAGE },
  );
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
