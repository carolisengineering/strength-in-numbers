import { describe, expect, it } from "vitest";
import type { RecordType } from "../src/enums.js";
import { bestIn, setRecordValueMilli, type RecordSet } from "../src/records.js";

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

/** Refactor PR 2b code review: a value outside RecordType (an unchecked cast) is refused, never returned as a number. */
describe("setRecordValueMilli on a name that is not a record type", () => {
  it("throws naming it", () => {
    expect(() => setRecordValueMilli("max_pace" as RecordType, set("a", 5))).toThrow("max_pace");
  });
});
