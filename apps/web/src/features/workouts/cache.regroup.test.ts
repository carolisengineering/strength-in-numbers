import { describe, expect, it } from "vitest";
import { planSessionChange, type SessionOp, type SessionPatch, type SessionSlot, type WorkoutDetail } from "@sin/core";

import { makeSet, makeWorkoutDetail } from "../../test/workoutFixtures";
import { layoutOf, withLayout, withRegroupApplied, withSetUpserted } from "./cache";

const NAMES = ["A", "B", "C", "D", "E", "F"];

function workout(groups: (number | null)[], sectionIndexes?: (number | null)[]): WorkoutDetail {
  return makeWorkoutDetail({
    sections: sectionIndexes ? [{ name: "First" }, { name: "Second" }] : [],
    exercises: groups.map((supersetGroup, i) => ({
      name: NAMES[i]!,
      modality: "weight_reps" as const,
      supersetGroup,
      sectionIndex: sectionIndexes?.[i] ?? null,
    })),
  });
}

const slotsOf = (detail: WorkoutDetail, from = 0, to = detail.exercises.length): SessionSlot[] =>
  detail.exercises.slice(from, to).map((e) => ({ id: e.id, group: e.supersetGroup }));

/** The planner's patches for `op` over a slice of the workout, made absolute as `useRegroup` does. */
function plan(detail: WorkoutDetail, op: SessionOp, from = 0, to = detail.exercises.length): { patches: SessionPatch[]; next: SessionSlot[] } {
  const planned = planSessionChange(slotsOf(detail, from, to), op);
  if (!planned.ok) throw new Error("the plan was refused");
  return { patches: planned.patches.map((p) => ("position" in p ? { ...p, position: p.position + from } : p)), next: planned.next };
}

const idOf = (detail: WorkoutDetail, name: string): string => detail.exercises.find((e) => e.exerciseNameSnapshot === name)!.id;
const names = (detail: WorkoutDetail): string[] => detail.exercises.map((e) => e.exerciseNameSnapshot);
const groups = (detail: WorkoutDetail): (number | null)[] => detail.exercises.map((e) => e.supersetGroup);
const positions = (detail: WorkoutDetail): number[] => detail.exercises.map((e) => e.position);

describe("10.8 AC2 — the redraw is what the server will store", () => {
  it("a plain move down of B in [A, B, C] gives [A, C, B], positions 0–2", () => {
    const before = workout([null, null, null]);
    const { patches } = plan(before, { type: "move", id: idOf(before, "B"), direction: "down" });
    const after = withRegroupApplied(before, patches);
    expect(names(after)).toEqual(["A", "C", "B"]);
    expect(positions(after)).toEqual([0, 1, 2]);
  });

  it("linking the B–C joint in [A(1), B(1), C, D] gives C group 1", () => {
    const before = workout([1, 1, null, null]);
    const { patches, next } = plan(before, { type: "toggleLink", index: 1 });
    const after = withRegroupApplied(before, patches);
    expect(groups(after)).toEqual([1, 1, 1, null]);
    expect(slotsOf(after)).toEqual(next);
  });

  it("moving a grouped edge exercise outward drops its group and moves it", () => {
    const before = workout([null, 1, 1, null]);
    const { patches, next } = plan(before, { type: "move", id: idOf(before, "C"), direction: "down" });
    const after = withRegroupApplied(before, patches);
    expect(names(after)).toEqual(["A", "B", "D", "C"]);
    expect(slotsOf(after)).toEqual(next);
    expect(after.exercises.find((e) => e.exerciseNameSnapshot === "C")!.supersetGroup).toBeNull();
    expect(positions(after)).toEqual([0, 1, 2, 3]);
  });

  it("unlinking a run of four at the middle keeps the planner's numbers, and an untouched group keeps its exercise objects", () => {
    const before = workout([3, 3, 3, 3, 7, 7]);
    const { patches, next } = plan(before, { type: "toggleLink", index: 1 });
    const after = withRegroupApplied(before, patches);
    expect(slotsOf(after)).toEqual(next);
    expect(groups(after).slice(4)).toEqual([7, 7]);
    expect(after.exercises[4]).toBe(before.exercises[4]);
    expect(after.exercises[5]).toBe(before.exercises[5]);
  });

  it("a move in the second section applies the offset positions and leaves the first section's exercises as they were", () => {
    const before = workout([null, null, null, null, null], [0, 0, 1, 1, 1]);
    const { patches } = plan(before, { type: "move", id: idOf(before, "C"), direction: "down" }, 2);
    expect(patches).toEqual([{ id: idOf(before, "C"), position: 3 }]);
    const after = withRegroupApplied(before, patches);
    expect(names(after)).toEqual(["A", "B", "D", "C", "E"]);
    expect(positions(after)).toEqual([0, 1, 2, 3, 4]);
    expect(after.exercises[0]).toBe(before.exercises[0]);
    expect(after.exercises[1]).toBe(before.exercises[1]);
    expect(after.exercises[4]).toBe(before.exercises[4]);
  });

  it("carries sets, notes and sections through untouched", () => {
    const base = workout([null, null, null]);
    const before: WorkoutDetail = {
      ...base,
      exercises: base.exercises.map((e, i) => (i === 1 ? { ...e, notes: "slow", sets: [makeSet({ workoutExerciseId: e.id })] } : e)),
    };
    const { patches } = plan(before, { type: "move", id: idOf(before, "B"), direction: "down" });
    const after = withRegroupApplied(before, patches);
    const moved = after.exercises.find((e) => e.exerciseNameSnapshot === "B")!;
    expect(moved.notes).toBe("slow");
    expect(moved.sets).toBe(before.exercises[1]!.sets);
    expect(after.sections).toBe(before.sections);
    expect(after.exercises[0]).toBe(before.exercises[0]);
  });

  it("skips an unknown id, and an empty plan returns the same object", () => {
    const before = workout([null, null]);
    expect(withRegroupApplied(before, [])).toBe(before);
    const after = withRegroupApplied(before, [{ id: "nobody", position: 0 }, { id: "nobody", supersetGroup: 4 }]);
    expect(names(after)).toEqual(["A", "B"]);
    expect(groups(after)).toEqual([null, null]);
  });
});

describe("10.8 AC4 — a failed change is taken back off the screen", () => {
  it("withLayout puts the order and groups back, and keeps a set logged since", () => {
    const before = workout([null, 1, 1, null]);
    const { patches } = plan(before, { type: "move", id: idOf(before, "C"), direction: "down" });
    const redrawn = withRegroupApplied(before, patches);
    const moved = redrawn.exercises.find((e) => e.exerciseNameSnapshot === "C")!;
    const logged = withSetUpserted(redrawn, makeSet({ workoutExerciseId: moved.id }));
    const back = withLayout(logged, layoutOf(before));
    expect(names(back)).toEqual(["A", "B", "C", "D"]);
    expect(groups(back)).toEqual([null, 1, 1, null]);
    expect(positions(back)).toEqual([0, 1, 2, 3]);
    expect(back.exercises[2]!.sets).toHaveLength(1);
  });

  it("an exercise the layout doesn't know keeps its place after the known ones; a matching layout returns the same object", () => {
    const before = workout([null, null]);
    expect(withLayout(before, layoutOf(before))).toBe(before);
    const three = workout([null, null, null]);
    const back = withLayout(three, layoutOf(three).slice(0, 2).reverse().map((row, position) => ({ ...row, position })));
    expect(names(back)).toEqual(["B", "A", "C"]);
    expect(positions(back)).toEqual([0, 1, 2]);
  });
});
