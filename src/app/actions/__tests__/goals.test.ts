import { describe, it, expect, vi, beforeEach } from "vitest";

// Action-seam tests: the DB-backed CRUD is mocked, so these verify the
// boundary itself (invalid input never reaches the module) and the
// per-month -> cumulative derivation, which runs for real (the pure
// "@/lib/goals/schemas" and "@/lib/goals/progress" submodules, untouched by
// this mock).

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

vi.mock("@/lib/goals", () => ({
  createGoal: vi.fn(),
  updateGoal: vi.fn(),
  deleteGoal: vi.fn(),
}));

import { revalidatePath } from "next/cache";
import { createGoal, updateGoal, deleteGoal } from "@/lib/goals";
import { cumulativeTargetFromMonthly } from "@/lib/goals/progress";
import { InvalidGoalTargetMonthError } from "@/lib/goals/errors";
import { createGoalAction, updateGoalAction, deleteGoalAction } from "@/app/actions/goals";

const VALID_ID = "3f8a2b1c-4d5e-4f6a-8b7c-9d0e1f2a3b4c";

const VALID_CUMULATIVE_INPUT = {
  mode: "cumulative" as const,
  name: "קרן חירום",
  startMonth: "2026-01",
  openingAmount: 5000,
  targetAmount: 30000,
  targetMonth: "2026-12" as string | null,
};

beforeEach(() => {
  vi.clearAllMocks();
});

// ── createGoalAction ─────────────────────────────────────────────────────────

describe("createGoalAction", () => {
  it("rejects invalid input with a formatted Hebrew error without touching the module", async () => {
    const result = await createGoalAction({ ...VALID_CUMULATIVE_INPUT, name: "" });

    expect(result.error).toContain("שם חובה");
    expect(result.fieldErrors?.name).toBe("שם חובה");
    expect(createGoal).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("rejects a malformed start month without touching the module", async () => {
    const result = await createGoalAction({ ...VALID_CUMULATIVE_INPUT, startMonth: "2026-13" });

    expect(result.fieldErrors?.startMonth).toBeTruthy();
    expect(createGoal).not.toHaveBeenCalled();
  });

  it("rejects a non-positive cumulative target amount", async () => {
    const result = await createGoalAction({ ...VALID_CUMULATIVE_INPUT, targetAmount: 0 });

    expect(result.fieldErrors?.targetAmount).toBeTruthy();
    expect(createGoal).not.toHaveBeenCalled();
  });

  it("rejects a monthly-mode goal missing its deadline (no span to derive over)", async () => {
    const result = await createGoalAction({
      mode: "monthly",
      name: "חופשה",
      startMonth: "2026-01",
      openingAmount: 0,
      monthlyAmount: 1000,
      targetMonth: null,
    });

    expect(result.fieldErrors?.targetMonth).toBeTruthy();
    expect(createGoal).not.toHaveBeenCalled();
  });

  it("delegates a cumulative-mode goal to the module and revalidates", async () => {
    vi.mocked(createGoal).mockResolvedValue("new-id");

    const result = await createGoalAction(VALID_CUMULATIVE_INPUT);

    expect(result).toEqual({ id: "new-id", targetAmount: 30000 });
    expect(createGoal).toHaveBeenCalledWith({
      name: "קרן חירום",
      startMonth: "2026-01",
      openingAmount: 5000,
      targetMonth: "2026-12",
      targetAmount: 30000,
    });
    expect(revalidatePath).toHaveBeenCalledWith("/settings");
    expect(revalidatePath).toHaveBeenCalledWith("/");
  });

  it("derives the byte-identical stored goal from per-month phrasing as the equivalent cumulative form", async () => {
    vi.mocked(createGoal).mockResolvedValue("new-id");

    // "₪1000 לחודש, ינואר עד דצמבר 2026" over the opening amount above.
    const monthlyAmount = (30000 - 5000) / 12;
    const result = await createGoalAction({
      mode: "monthly",
      name: "קרן חירום",
      startMonth: "2026-01",
      openingAmount: 5000,
      monthlyAmount,
      targetMonth: "2026-12",
    });

    // The module's own pure derivation is the reference: the action must
    // resolve to exactly what it would compute, not an approximation.
    const expectedTargetAmount = cumulativeTargetFromMonthly(
      5000,
      monthlyAmount,
      { year: 2026, month: 1 },
      { year: 2026, month: 12 },
    );

    expect(createGoal).toHaveBeenCalledWith({
      name: "קרן חירום",
      startMonth: "2026-01",
      openingAmount: 5000,
      targetMonth: "2026-12",
      targetAmount: expectedTargetAmount,
    });
    // Cross-checked against the equivalent cumulative-mode call above:
    // identical stored shape, down to the number.
    expect(vi.mocked(createGoal).mock.calls[0][0]).toEqual({
      name: "קרן חירום",
      startMonth: "2026-01",
      openingAmount: 5000,
      targetMonth: "2026-12",
      targetAmount: 30000,
    });
    // The result the client's optimistic row reads from also carries the
    // same derived amount, so it never has to re-derive it itself.
    expect(result.targetAmount).toBe(30000);
  });

  it("surfaces InvalidGoalTargetMonthError as a field error on targetMonth, never a thrown 500", async () => {
    vi.mocked(createGoal).mockRejectedValue(new InvalidGoalTargetMonthError());

    const result = await createGoalAction(VALID_CUMULATIVE_INPUT);

    expect(result.error).toBeTruthy();
    expect(result.fieldErrors?.targetMonth).toBeTruthy();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("rethrows unexpected module failures", async () => {
    vi.mocked(createGoal).mockRejectedValue(new Error("connection refused"));

    await expect(createGoalAction(VALID_CUMULATIVE_INPUT)).rejects.toThrow("connection refused");
  });
});

// ── updateGoalAction ─────────────────────────────────────────────────────────

describe("updateGoalAction", () => {
  it("rejects a malformed id without touching the module", async () => {
    const result = await updateGoalAction({ id: "not-a-uuid", ...VALID_CUMULATIVE_INPUT });

    expect(result.error).toContain("מזהה יעד לא תקין");
    expect(updateGoal).not.toHaveBeenCalled();
  });

  it("delegates a cumulative-mode update to the module and revalidates", async () => {
    const result = await updateGoalAction({ id: VALID_ID, ...VALID_CUMULATIVE_INPUT });

    expect(result).toEqual({ updated: true, targetAmount: 30000 });
    expect(updateGoal).toHaveBeenCalledWith(VALID_ID, {
      name: "קרן חירום",
      startMonth: "2026-01",
      openingAmount: 5000,
      targetMonth: "2026-12",
      targetAmount: 30000,
    });
    expect(revalidatePath).toHaveBeenCalledWith("/settings");
    expect(revalidatePath).toHaveBeenCalledWith("/");
  });

  it("derives the same cumulative target amount for a monthly-mode update", async () => {
    const monthlyAmount = 500;
    const result = await updateGoalAction({
      id: VALID_ID,
      mode: "monthly",
      name: "חופשה",
      startMonth: "2026-03",
      openingAmount: 0,
      monthlyAmount,
      targetMonth: "2026-08",
    });

    const expectedTargetAmount = cumulativeTargetFromMonthly(
      0,
      monthlyAmount,
      { year: 2026, month: 3 },
      { year: 2026, month: 8 },
    );
    expect(result.targetAmount).toBe(expectedTargetAmount);

    expect(updateGoal).toHaveBeenCalledWith(VALID_ID, {
      name: "חופשה",
      startMonth: "2026-03",
      openingAmount: 0,
      targetMonth: "2026-08",
      targetAmount: expectedTargetAmount,
    });
  });

  it("surfaces InvalidGoalTargetMonthError as a field error on targetMonth", async () => {
    vi.mocked(updateGoal).mockRejectedValue(new InvalidGoalTargetMonthError());

    const result = await updateGoalAction({ id: VALID_ID, ...VALID_CUMULATIVE_INPUT });

    expect(result.fieldErrors?.targetMonth).toBeTruthy();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("rethrows unexpected module failures", async () => {
    vi.mocked(updateGoal).mockRejectedValue(new Error("connection refused"));

    await expect(updateGoalAction({ id: VALID_ID, ...VALID_CUMULATIVE_INPUT })).rejects.toThrow(
      "connection refused",
    );
  });
});

// ── target above the opening (#402) ──────────────────────────────────────────

describe("a goal's target must be above its opening", () => {
  // Invented: the ticket's example, ₪3,000 opening against a ₪2,000 target by June 2027.
  const COVERED_INPUT = {
    mode: "cumulative" as const,
    name: "קרן לדוגמה",
    startMonth: "2026-09",
    openingAmount: 3000,
    targetAmount: 2000,
    targetMonth: "2027-06" as string | null,
  };
  const MESSAGE = "סכום היעד חייב להיות גבוה מסכום הפתיחה";

  it.each([
    ["below", 2000],
    ["equal to", 3000],
  ])(
    "refuses to create a goal whose target is %s its opening, beside the target field",
    async (_, targetAmount) => {
      const result = await createGoalAction({ ...COVERED_INPUT, targetAmount });

      expect(result.fieldErrors).toEqual({ targetAmount: MESSAGE });
      expect(createGoal).not.toHaveBeenCalled();
      expect(revalidatePath).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["below", 2000],
    ["equal to", 3000],
  ])("refuses an edit that leaves the target %s the opening", async (_, targetAmount) => {
    const result = await updateGoalAction({ id: VALID_ID, ...COVERED_INPUT, targetAmount });

    expect(result.fieldErrors).toEqual({ targetAmount: MESSAGE });
    expect(updateGoal).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("refuses an edit that raises the opening to the target", async () => {
    const result = await updateGoalAction({
      id: VALID_ID,
      ...VALID_CUMULATIVE_INPUT,
      openingAmount: 30000,
    });

    expect(result.fieldErrors).toEqual({ targetAmount: MESSAGE });
    expect(updateGoal).not.toHaveBeenCalled();
  });

  it("accepts a target one agora above the opening", async () => {
    vi.mocked(createGoal).mockResolvedValue("new-id");

    const result = await createGoalAction({ ...COVERED_INPUT, targetAmount: 3000.01 });

    expect(result).toEqual({ id: "new-id", targetAmount: 3000.01 });
    expect(vi.mocked(createGoal).mock.calls[0][0]).toMatchObject({
      openingAmount: 3000,
      targetAmount: 3000.01,
    });
  });

  // The amount columns hold agorot (decimal(12,2)), so the rule judges the
  // amounts as they would be stored, not as typed.
  it.each([
    ["a target above the opening by less than half an agora", 3000, 3000.004],
    ["an opening below the target by less than half an agora", 1999.996, 2000],
  ])("refuses %s, which would store equal to it", async (_, openingAmount, targetAmount) => {
    const input = { ...COVERED_INPUT, openingAmount, targetAmount };

    const created = await createGoalAction(input);
    const updated = await updateGoalAction({ id: VALID_ID, ...input });

    expect(created.fieldErrors).toEqual({ targetAmount: MESSAGE });
    expect(updated.fieldErrors).toEqual({ targetAmount: MESSAGE });
    expect(createGoal).not.toHaveBeenCalled();
    expect(updateGoal).not.toHaveBeenCalled();
  });

  it("refuses a per-month entry whose derived target rounds to the opening", async () => {
    const monthly = {
      mode: "monthly" as const,
      name: "קרן לדוגמה",
      startMonth: "2026-09",
      openingAmount: 3000,
      monthlyAmount: 0.001,
      targetMonth: "2026-09",
    };

    const created = await createGoalAction(monthly);
    const updated = await updateGoalAction({ id: VALID_ID, ...monthly });

    const fieldErrors = { monthlyAmount: "הסכום לחודש חייב להעלות את היעד מעל סכום הפתיחה" };
    expect(created.fieldErrors).toEqual(fieldErrors);
    expect(updated.fieldErrors).toEqual(fieldErrors);
    expect(createGoal).not.toHaveBeenCalled();
    expect(updateGoal).not.toHaveBeenCalled();
  });

  it("passes the store the opening and target rounded to agorot, as the check judged them", async () => {
    vi.mocked(createGoal).mockResolvedValue("new-id");

    const result = await createGoalAction({
      ...COVERED_INPUT,
      openingAmount: 2000.004,
      targetAmount: 3000.006,
    });

    expect(createGoal).toHaveBeenCalledWith({
      name: "קרן לדוגמה",
      startMonth: "2026-09",
      openingAmount: 2000,
      targetAmount: 3000.01,
      targetMonth: "2027-06",
    });
    expect(result.targetAmount).toBe(3000.01);
  });

  it("leaves a non-positive target to its own message", async () => {
    const result = await createGoalAction({ ...COVERED_INPUT, targetAmount: 0 });

    expect(result.fieldErrors).toEqual({ targetAmount: "סכום היעד חייב להיות חיובי" });
    expect(result.error).not.toContain(MESSAGE);
  });

  it("refuses a per-month entry with a malformed month by its format alone", async () => {
    const result = await createGoalAction({
      mode: "monthly",
      name: "קרן לדוגמה",
      startMonth: "2026-13",
      openingAmount: 3000,
      monthlyAmount: 500,
      targetMonth: "2027-06",
    });

    expect(result.fieldErrors).toEqual({ startMonth: "פורמט חודש לא תקין (חודש/שנה)" });
    expect(createGoal).not.toHaveBeenCalled();
  });

  it("leaves a per-month entry whose target month is before its start to the target-month refusal", async () => {
    vi.mocked(createGoal).mockRejectedValue(new InvalidGoalTargetMonthError());

    const result = await createGoalAction({
      mode: "monthly",
      name: "קרן לדוגמה",
      startMonth: "2026-09",
      openingAmount: 3000,
      monthlyAmount: 500,
      targetMonth: "2026-06",
    });

    expect(result.fieldErrors).toEqual({
      targetMonth: "חודש היעד לא יכול להיות לפני חודש ההתחלה",
    });
  });
});

// ── deleteGoalAction ─────────────────────────────────────────────────────────

describe("deleteGoalAction", () => {
  it("rejects a malformed id without touching the module", async () => {
    const result = await deleteGoalAction({ id: "42" });

    expect(result.error).toContain("מזהה יעד לא תקין");
    expect(deleteGoal).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("delegates valid input to the module and revalidates", async () => {
    const result = await deleteGoalAction({ id: VALID_ID });

    expect(result).toEqual({ deleted: true });
    expect(deleteGoal).toHaveBeenCalledWith(VALID_ID);
    expect(revalidatePath).toHaveBeenCalledWith("/settings");
    expect(revalidatePath).toHaveBeenCalledWith("/");
  });
});
