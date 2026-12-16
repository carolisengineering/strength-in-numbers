import { describe, expect, it } from "vitest";
import { NotFoundError } from "../../src/errors/app-error.js";
import {
  exerciseMissing,
  routineMissing,
  SET_MISSING,
  setMissing,
  WORKOUT_EXERCISE_MISSING,
  workoutExerciseMissing,
  workoutMissing,
  workoutSectionMissing,
} from "../../src/repositories/not-found.js";

// Refactor 2 PR 5 §2.1: each text is copied by hand from the code it replaced, so a one-character drift fails here.
describe("refactor 2 PR 5 — not-found builders keep today's texts", () => {
  it.each([
    ["setMissing", setMissing, "set not found or not owned by the acting user"],
    ["routineMissing", routineMissing, "routine not found or not owned by the acting user"],
    ["workoutSectionMissing", workoutSectionMissing, "workout section not found or not owned by the acting user"],
    ["exerciseMissing", exerciseMissing, "exercise not found or not visible to the acting user"],
    ["workoutMissing", workoutMissing, "workout not found or not owned by the acting user"],
    ["workoutExerciseMissing", workoutExerciseMissing, "workout exercise not found or not owned by the acting user"],
  ])("%s builds a NotFoundError with its text", (_name, build, text) => {
    const err = build();
    expect(err).toBeInstanceOf(NotFoundError);
    expect(err.message).toBe(text);
  });

  it("each call builds a new error", () => {
    expect(setMissing()).not.toBe(setMissing());
  });

  it("exports the texts lockedWorkoutSpan takes", () => {
    expect(SET_MISSING).toBe("set not found or not owned by the acting user");
    expect(WORKOUT_EXERCISE_MISSING).toBe("workout exercise not found or not owned by the acting user");
  });
});
