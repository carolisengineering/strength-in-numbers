import { RoutineWriteSchema, routinePlanFromWorkout, type Modality, type WorkoutDetail } from "@sin/core";
import { describe, expect, it } from "vitest";

import { exerciseId } from "../../../test/catalogFixtures";
import { makeSet, makeWorkoutDetail } from "../../../test/workoutFixtures";
import { toRoutineInput } from "../validateDraft";
import { draftFromWorkout } from "./draftFromWorkout";

/**
 * `RoutineEditor` takes `initial.draft` as it is (no `settle` pass), so the draft built from a workout must already
 * be one the request builder and the server's schema accept. These workouts sit on every limit at once.
 */
type Spec = NonNullable<Parameters<typeof makeWorkoutDetail>[0]>;
type ExerciseSpec = NonNullable<Spec["exercises"]>[number];

const MODALITIES: readonly Modality[] = ["weight_reps", "bodyweight_reps", "weighted_bodyweight", "duration", "distance_duration", "calories", "weight_distance", "weight_duration"];

function send(workout: WorkoutDetail) {
  const modalityOfExercise = new Map(workout.exercises.map((e) => [e.exerciseId as string, e.modalitySnapshot]));
  const plan = routinePlanFromWorkout(workout, (id) => ({ id, modality: modalityOfExercise.get(id)!, name: "x" }), { fallbackName: "Workout Oct 2", otherSectionName: "Other exercises" });
  const body = toRoutineInput(draftFromWorkout(plan), { modalityOf: (id) => modalityOfExercise.get(id) ?? null });
  return { plan, body, parsed: RoutineWriteSchema.safeParse(body) };
}

const exercise = (n: number, over: Partial<ExerciseSpec> = {}): ExerciseSpec => ({
  modality: "weight_reps",
  name: `Exercise ${n}`,
  exerciseId: exerciseId(100 + n),
  sets: [makeSet({ setNumber: 1 })],
  ...over,
});

const finished = (over: Spec): WorkoutDetail => makeWorkoutDetail({ endedAt: "2026-10-02T19:00:00.000Z", ...over });

describe("10.9 AC2, AC5 — every draft built from a workout is one the routine write accepts", () => {
  it("a superset of 10 becomes 8 and 2", () => {
    const { plan, parsed } = send(finished({ exercises: Array.from({ length: 10 }, (_, i) => exercise(i, { supersetGroup: 3 })) }));
    expect(plan.items.map((i) => i.supersetGroup)).toEqual([1, 1, 1, 1, 1, 1, 1, 1, 2, 2]);
    expect(parsed.success).toBe(true);
  });

  it("the 30-exercise cut through a superset leaves its last member ungrouped", () => {
    const { plan, parsed } = send(finished({ exercises: Array.from({ length: 32 }, (_, i) => exercise(i, i >= 29 ? { supersetGroup: 9 } : {})) }));
    expect(plan.items).toHaveLength(30);
    expect(plan.items[29]!.supersetGroup).toBeNull();
    expect(plan.supersetsAdjusted).toBe(true);
    expect(parsed.success).toBe(true);
  });

  it("nine sections with loose runs between them, a timed one and long text", () => {
    const sections = Array.from({ length: 7 }, (_, i) => ({ name: `${"S".repeat(45)}${i}`, notes: "n".repeat(2500), ...(i === 0 ? { timer: { format: "time_cap" as const, capSeconds: 600 } } : {}) }));
    const { plan, body, parsed } = send(
      finished({
        title: "T".repeat(120),
        notes: "w".repeat(3000),
        routineNotes: "r".repeat(1500),
        sections,
        exercises: [
          exercise(0),
          exercise(1, { sectionIndex: 0, supersetGroup: 1, notes: "i".repeat(700) }),
          exercise(2, { sectionIndex: 0, supersetGroup: 1 }),
          exercise(3),
          ...[1, 2, 3, 4, 5, 6].map((i) => exercise(10 + i, { sectionIndex: i })),
          exercise(20, { supersetGroup: 4 }),
          exercise(21, { supersetGroup: 4 }),
        ],
      }),
    );
    expect(plan.sections).toHaveLength(8);
    expect(body.sections).toHaveLength(8);
    expect(body.items).toHaveLength(10);
    expect(parsed.success).toBe(true);
  });

  it("an empty section between two used ones, and a section in two pieces", () => {
    const { plan, parsed } = send(
      finished({
        sections: [{ name: "S0" }, { name: "S1" }, { name: "S2" }],
        exercises: [exercise(0, { sectionIndex: 0 }), exercise(1), exercise(2, { sectionIndex: 0 }), exercise(3, { sectionIndex: 2 })],
      }),
    );
    expect(parsed.success).toBe(true);
    expect(plan.notices.map((n) => n.code)).toEqual(["section-joined"]);
  });

  it.each(MODALITIES)("a %s exercise with 22 sets carrying every measure", (modality) => {
    const sets = Array.from({ length: 22 }, (_, i) =>
      makeSet({ setNumber: i + 1, setType: i === 0 ? "warmup" : "working", reps: i === 1 ? 0 : 150 - i * 7, weight: 42.5, weightUnit: i % 2 ? "lb" : "kg", durationS: 30, calories: 12 }),
    );
    const { plan, parsed } = send(finished({ exercises: [exercise(1, { modality, sets, targetRpe: 8.5, restSeconds: 900 }), exercise(2, { modality, sets: [] })] }));
    expect(plan.items[0]!.rows).toHaveLength(20);
    expect(parsed.success).toBe(true);
  });
});
