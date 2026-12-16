import { describe, expect, it } from "vitest";
import {
  buildImportPlan,
  readWorkoutText,
  routinePlanFromWorkout,
  RoutineItemInputSchema,
  type ReadResult,
  type WorkoutDetail,
} from "../src/index.js";

/**
 * Refactor 2 PR 6 §2.3: the planned-reps (1–100) and target-RPE (6–10, step 0.5) limits are named where they were bare
 * numbers. These pin today's edges through the public functions, so naming them changes nothing.
 */

const EXERCISE_ID = "00000000-0000-4000-8000-000000000001";

describe("refactor 2 PR 6 — a routine item's target RPE", () => {
  it.each([
    [5.5, false],
    [6, true],
    [6.25, false],
    [10, true],
    [10.5, false],
  ])("targetRpe %s parses: %s", (targetRpe, ok) => {
    expect(RoutineItemInputSchema.safeParse({ exerciseId: EXERCISE_ID, targetRpe }).success).toBe(ok);
  });
});

describe("refactor 2 PR 6 — the import plan keeps a read row's reps only within 1–100", () => {
  const base = readWorkoutText(["Strength", "3 Sets:", "10 Curl", "x."].join("\n"));
  const withReps = (reps: number): ReadResult => ({
    ...base,
    items: [{ ...base.items[0]!, rows: [{ repsLow: reps, repsHigh: reps }] }],
  });

  it("the base read has one item with rows", () => {
    expect(base.items).toHaveLength(1);
    expect(base.items[0]!.rows).not.toBeNull();
  });

  it.each([
    [0, null],
    [1, 1],
    [100, 100],
    [101, null],
  ])("reps %s → target reps %s", (reps, kept) => {
    const item = buildImportPlan(withReps(reps), () => "weight_reps").items[0]!;
    expect(item.form).toMatchObject({ kind: "quick", targetRepsLow: kept, targetRepsHigh: kept });
  });
});

describe("refactor 2 PR 6 — the reader's rep forms keep 1–100 (review focus 5)", () => {
  const read = (line: string) => readWorkoutText(`Workout\n- ${line}`).items.map((i) => ({ name: i.name, quickReps: i.quickReps }));

  it.each([
    ["100 push-ups", [{ name: "push-ups", quickReps: { repsLow: 100, repsHigh: 100 } }]],
    ["101 push-ups", []],
    ["50/50 lunges", [{ name: "lunges", quickReps: { repsLow: 100, repsHigh: 100 } }]],
    ["50/51 lunges", []],
    ["0/5 lunges", []],
    ["5/0 lunges", []],
    ["1-100 squats", [{ name: "squats", quickReps: { repsLow: 1, repsHigh: 100 } }]],
    ["1-101 squats", []],
    ["0-5 squats", []],
  ])("%s", (line, items) => {
    expect(read(line)).toEqual(items);
  });
});

describe("refactor 2 PR 6 — a workout's RPE becomes the routine's target only within 6–10, step 0.5", () => {
  const AT = "2026-11-28T10:00:00.000Z";
  const workoutWithRpe = (targetRpe: number): WorkoutDetail =>
    ({
      id: "00000000-0000-4000-8000-000000000010",
      title: "Test",
      notes: null,
      startedAt: AT,
      endedAt: AT,
      localDate: "2026-11-28",
      tzOffsetMinutes: 0,
      clientGeneratedId: "00000000-0000-4000-8000-000000000011",
      source: "manual",
      createdAt: AT,
      updatedAt: AT,
      routineName: null,
      plannedDurationSeconds: null,
      routineNotes: null,
      routineIsOneOff: false,
      sections: [],
      exercises: [
        {
          id: "00000000-0000-4000-8000-000000000012",
          workoutId: "00000000-0000-4000-8000-000000000010",
          position: 0,
          exerciseId: EXERCISE_ID,
          exerciseNameSnapshot: "Squat",
          modalitySnapshot: "weight_reps",
          notes: null,
          createdAt: AT,
          updatedAt: AT,
          targetSets: null,
          targetRepsLow: null,
          targetRepsHigh: null,
          targetRpe,
          restSeconds: null,
          supersetGroup: null,
          plannedSets: [],
          sectionId: null,
          sets: [],
        },
      ],
    }) as unknown as WorkoutDetail;

  it.each([
    [5.5, null],
    [6, 6],
    [6.25, null],
    [10, 10],
  ])("logged RPE %s → target %s", (rpe, target) => {
    const p = routinePlanFromWorkout(
      workoutWithRpe(rpe),
      (id) => ({ id, modality: "weight_reps", name: "Squat" }),
      { fallbackName: "Workout Nov 28", otherSectionName: "Other exercises" },
    );
    expect(p.items[0]!.targetRpe).toBe(target);
  });
});
