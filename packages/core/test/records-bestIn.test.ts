import { describe, expect, it } from "vitest";
import { bestIn, type RecordSet } from "../src/records.js";

/** Refactor PR 2b — one "best set in a workout" for computeRecords and the progress series. */
const set = (setId: string, reps: number | null): RecordSet => ({
  setId,
  workoutId: "w1",
  modality: "bodyweight_reps",
  weightKgMilli: null,
  reps,
});

describe("bestIn", () => {
  it("returns the first set with the highest positive value", () => {
    const group = [set("a", null), set("b", 0), set("c", 8), set("d", 10), set("e", 10), set("f", 9)];
    expect(bestIn("max_reps", group)).toEqual({ value: 10_000, set: group[3] });
  });

  it("is null when no set has a positive value, or there are no sets", () => {
    expect(bestIn("max_reps", [set("a", null), set("b", 0)])).toBeNull();
    expect(bestIn("max_reps", [])).toBeNull();
  });
});
