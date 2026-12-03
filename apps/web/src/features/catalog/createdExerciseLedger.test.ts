import { normalizeExerciseName } from "@sin/core";
import { describe, expect, it } from "vitest";

import { exerciseId, makeExercise } from "../../test/catalogFixtures";
import { CreatedExerciseLedger } from "./createdExerciseLedger";
import { catalogNameIndex } from "./nameIndex";

const EMPTY = catalogNameIndex([]);
const BENCH = normalizeExerciseName("Bench Press");

/** A ledger whose first attempt recorded `key` → `id` under `nameKey`, now on its second attempt. */
function retried(key: string, id: string, nameKey: string): CreatedExerciseLedger {
  const ledger = new CreatedExerciseLedger();
  ledger.startAttempt();
  ledger.record(key, id, nameKey);
  ledger.startAttempt();
  return ledger;
}

describe("Refactor PR 9 — what an earlier Save created (Spec 10.4 AC31–AC33, Spec 20.0 AC29)", () => {
  it("the first attempt is not a retry, and every later one is", () => {
    const ledger = new CreatedExerciseLedger();
    expect(ledger.startAttempt()).toBe(false);
    expect(ledger.startAttempt()).toBe(true);
    expect(ledger.startAttempt()).toBe(true);
  });

  it("Review Focus 1 — a first attempt reuses an earlier create by name alone, with an empty index", () => {
    const ledger = new CreatedExerciseLedger();
    ledger.record("a", exerciseId(1), BENCH);
    ledger.startAttempt();
    expect(ledger.resolve("a", BENCH, EMPTY)).toBe(exerciseId(1));
  });

  it("Review Focus 1 — a retry reuses an earlier create only while its id is still visible", () => {
    const visible = catalogNameIndex([makeExercise({ id: exerciseId(1), name: "Bench Press" })]);
    expect(retried("a", exerciseId(1), BENCH).resolve("a", BENCH, visible)).toBe(exerciseId(1));
    expect(retried("a", exerciseId(1), BENCH).resolve("a", BENCH, EMPTY)).toBeUndefined();
  });

  it("Review Focus 1 — a retry whose earlier create is gone falls through to the by-name find", () => {
    const ledger = retried("a", exerciseId(1), BENCH);
    const visible = catalogNameIndex([makeExercise({ id: exerciseId(2), name: "bench press" })]);
    expect(ledger.resolve("a", BENCH, visible)).toBe(exerciseId(2));
    expect(ledger.get("a")).toEqual({ id: exerciseId(2), nameKey: BENCH });
  });

  it("Review Focus 2 — a retry finds a lost create by name and records it, so a third attempt reuses it", () => {
    const ledger = new CreatedExerciseLedger();
    ledger.startAttempt();
    ledger.startAttempt();
    const visible = catalogNameIndex([makeExercise({ id: exerciseId(5), name: "Bench Press" })]);
    expect(ledger.resolve("a", BENCH, visible)).toBe(exerciseId(5));
    expect(ledger.get("a")).toEqual({ id: exerciseId(5), nameKey: BENCH });
    expect(ledger.size).toBe(1);
    // The third attempt reuses it while it is still visible, whatever else the catalog now holds by that name.
    ledger.startAttempt();
    const later = catalogNameIndex([makeExercise({ id: exerciseId(6), name: "Bench Press" }), makeExercise({ id: exerciseId(5), name: "Bench Press" })]);
    expect(ledger.resolve("a", BENCH, later)).toBe(exerciseId(5));
  });

  it("Review Focus 3 — a renamed card does not reuse, and on a retry a row of the new name is preferred", () => {
    const first = new CreatedExerciseLedger();
    first.record("a", exerciseId(1), BENCH);
    first.startAttempt();
    expect(first.resolve("a", normalizeExerciseName("Incline Press"), EMPTY)).toBeUndefined();

    const ledger = retried("a", exerciseId(1), BENCH);
    const visible = catalogNameIndex([makeExercise({ id: exerciseId(1), name: "Bench Press" }), makeExercise({ id: exerciseId(9), name: "Incline Press" })]);
    expect(ledger.resolve("a", normalizeExerciseName("Incline Press"), visible)).toBe(exerciseId(9));
    expect(ledger.get("a")).toEqual({ id: exerciseId(9), nameKey: normalizeExerciseName("Incline Press") });
  });

  it("a first attempt never finds by name", () => {
    const ledger = new CreatedExerciseLedger();
    ledger.startAttempt();
    const visible = catalogNameIndex([makeExercise({ id: exerciseId(5), name: "Bench Press" })]);
    expect(ledger.resolve("a", BENCH, visible)).toBeUndefined();
    expect(ledger.size).toBe(0);
  });

  it("Review Focus 5 — a name with no letter or digit finds nothing by name", () => {
    const ledger = new CreatedExerciseLedger();
    ledger.startAttempt();
    ledger.startAttempt();
    const visible = catalogNameIndex([makeExercise({ id: exerciseId(5), name: "- • !" })]);
    expect(ledger.resolve("a", normalizeExerciseName("- • !"), visible)).toBeUndefined();
    expect(ledger.size).toBe(0);
  });

  it("record and get keep each key's latest create", () => {
    const ledger = new CreatedExerciseLedger();
    expect(ledger.get("a")).toBeUndefined();
    ledger.record("a", exerciseId(1), BENCH);
    ledger.record("b", exerciseId(2), normalizeExerciseName("Row"));
    ledger.record("a", exerciseId(3), BENCH);
    expect(ledger.get("a")).toEqual({ id: exerciseId(3), nameKey: BENCH });
    expect(ledger.size).toBe(2);
  });
});
