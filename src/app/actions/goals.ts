"use server";

import { revalidatePath } from "next/cache";
import { formatZodError, formatZodFieldErrors, type FieldErrors } from "@/lib/api-utils";
import {
  createGoal,
  updateGoal,
  deleteGoal,
  reorderGoal,
  archiveGoal,
  setTrackingSinceMonth,
} from "@/lib/goals";
// The pure derivation (in schemas) and the typed error are imported from their
// dedicated (non-DB) submodules rather than the barrel, so action-seam tests
// can mock "@/lib/goals" (the DB-backed CRUD) while still exercising the real
// derivation math and instanceof checks.
import { InvalidGoalTargetMonthError } from "@/lib/goals/errors";
import type { GoalWriteData } from "@/lib/goals/store";
import {
  createGoalFormSchema,
  updateGoalFormSchema,
  goalIdSchema,
  reorderGoalSchema,
  trackingSinceSchema,
  storedGoalAmounts,
  type GoalFormValues,
} from "@/lib/goals/schemas";

const TARGET_MONTH_MESSAGE = "חודש היעד לא יכול להיות לפני חודש ההתחלה";

function targetMonthErrorResult(err: unknown): { error: string; fieldErrors: FieldErrors } | null {
  if (err instanceof InvalidGoalTargetMonthError) {
    return { error: TARGET_MONTH_MESSAGE, fieldErrors: { targetMonth: TARGET_MONTH_MESSAGE } };
  }
  return null;
}

function revalidateGoalPages() {
  revalidatePath("/settings");
  revalidatePath("/");
}

/** Resolves either form entry mode to the single stored shape, with the amounts its schema checked. */
function toWriteData(values: GoalFormValues): GoalWriteData {
  const { name, startMonth, targetMonth } = values;
  return { name, startMonth, targetMonth, ...storedGoalAmounts(values) };
}

export async function createGoalAction(
  data: unknown,
): Promise<{ id?: string; targetAmount?: number; error?: string; fieldErrors?: FieldErrors }> {
  const parsed = createGoalFormSchema.safeParse(data);
  if (!parsed.success) {
    return { error: formatZodError(parsed.error), fieldErrors: formatZodFieldErrors(parsed.error) };
  }

  const writeData = toWriteData(parsed.data);
  try {
    const id = await createGoal(writeData);
    revalidateGoalPages();
    // The stored target rides back for the client's optimistic row
    // (goals-section.tsx): a per-month entry has no target until it is derived.
    return { id, targetAmount: writeData.targetAmount };
  } catch (err) {
    const targetMonthResult = targetMonthErrorResult(err);
    if (targetMonthResult) return targetMonthResult;
    throw err;
  }
}

export async function updateGoalAction(data: unknown): Promise<{
  updated?: boolean;
  targetAmount?: number;
  error?: string;
  fieldErrors?: FieldErrors;
}> {
  const parsed = updateGoalFormSchema.safeParse(data);
  if (!parsed.success) {
    return { error: formatZodError(parsed.error), fieldErrors: formatZodFieldErrors(parsed.error) };
  }

  const { id, ...values } = parsed.data;
  const writeData = toWriteData(values);

  try {
    await updateGoal(id, writeData);
    revalidateGoalPages();
    return { updated: true, targetAmount: writeData.targetAmount };
  } catch (err) {
    const targetMonthResult = targetMonthErrorResult(err);
    if (targetMonthResult) return targetMonthResult;
    throw err;
  }
}

export async function deleteGoalAction(
  data: unknown,
): Promise<{ deleted?: boolean; error?: string }> {
  const parsed = goalIdSchema.safeParse(data);
  if (!parsed.success) {
    return { error: formatZodError(parsed.error) };
  }

  await deleteGoal(parsed.data.id);
  revalidateGoalPages();
  return { deleted: true };
}

export async function reorderGoalAction(
  data: unknown,
): Promise<{ reordered?: boolean; error?: string }> {
  const parsed = reorderGoalSchema.safeParse(data);
  if (!parsed.success) {
    return { error: formatZodError(parsed.error) };
  }

  await reorderGoal(parsed.data.id, parsed.data.direction);
  revalidateGoalPages();
  return { reordered: true };
}

export async function archiveGoalAction(
  data: unknown,
): Promise<{ archived?: boolean; error?: string }> {
  const parsed = goalIdSchema.safeParse(data);
  if (!parsed.success) {
    return { error: formatZodError(parsed.error) };
  }

  await archiveGoal(parsed.data.id);
  revalidateGoalPages();
  return { archived: true };
}

export async function setTrackingSinceAction(
  data: unknown,
): Promise<{ updated?: boolean; error?: string; fieldErrors?: FieldErrors }> {
  const parsed = trackingSinceSchema.safeParse(data);
  if (!parsed.success) {
    return { error: formatZodError(parsed.error), fieldErrors: formatZodFieldErrors(parsed.error) };
  }

  await setTrackingSinceMonth(parsed.data.month);
  revalidateGoalPages();
  return { updated: true };
}
