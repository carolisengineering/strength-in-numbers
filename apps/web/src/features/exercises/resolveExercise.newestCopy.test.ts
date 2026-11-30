import { describe, expect, it } from "vitest";

import { exerciseId, makeExercise } from "../../test/catalogFixtures";
import { newestCopyOf } from "./resolveExercise";

const base = makeExercise({ id: exerciseId(1), name: "Bench Press" });
const fork = (n: number, from: number, over: Record<string, unknown> = {}) =>
  makeExercise({ id: exerciseId(n), name: `Bench ${n}`, forkedFromExerciseId: exerciseId(from), createdAt: `2026-02-0${n}T00:00:00.000Z`, ...over });

describe("10.9 AC6 — newestCopyOf answers the lifter's newest copy of an exercise", () => {
  it("answers the row itself when nothing was copied from it", () => {
    expect(newestCopyOf([base], exerciseId(1))?.id).toBe(exerciseId(1));
  });

  it("answers the newest active copy", () => {
    expect(newestCopyOf([base, fork(2, 1), fork(3, 1)], exerciseId(1))?.id).toBe(exerciseId(3));
  });

  it("follows a copy of a copy", () => {
    expect(newestCopyOf([base, fork(2, 1), fork(3, 2)], exerciseId(1))?.id).toBe(exerciseId(3));
  });

  it("skips a retired copy", () => {
    expect(newestCopyOf([base, fork(2, 1, { isActive: false })], exerciseId(1))?.id).toBe(exerciseId(1));
  });

  it("answers null for an id the catalog lacks, or a retired row with no copy", () => {
    expect(newestCopyOf([base], exerciseId(9))).toBeNull();
    expect(newestCopyOf([makeExercise({ id: exerciseId(4), isActive: false })], exerciseId(4))).toBeNull();
  });

  it("answers the copy of a row the catalog no longer holds", () => {
    expect(newestCopyOf([fork(2, 1)], exerciseId(1))?.id).toBe(exerciseId(2));
  });

  it("stops after 10 hops", () => {
    const chain = Array.from({ length: 14 }, (_, i) => makeExercise({ id: exerciseId(i + 2), forkedFromExerciseId: exerciseId(i + 1) }));
    expect(newestCopyOf([base, ...chain], exerciseId(1))?.id).toBe(exerciseId(11));
  });
});
