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
  ledger.startAttempt([]);
  ledger.record(key, id, nameKey);
  ledger.startAttempt([]);
  return ledger;
}

describe("Refactor PR 9 — what an earlier Save created (Spec 10.4 AC31–AC33, Spec 20.0 AC29)", () => {
  it("the first attempt is not a retry, and every later one is", () => {
    const ledger = new CreatedExerciseLedger();
    expect(ledger.startAttempt([])).toBe(false);
    expect(ledger.startAttempt([])).toBe(true);
    expect(ledger.startAttempt([])).toBe(true);
  });

  it("Review Focus 1 — a first attempt reuses an earlier create by name alone, with an empty index", () => {
    const ledger = new CreatedExerciseLedger();
    ledger.record("a", exerciseId(1), BENCH);
    ledger.startAttempt([]);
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
    ledger.startAttempt([]);
    ledger.startAttempt([]);
    const visible = catalogNameIndex([makeExercise({ id: exerciseId(5), name: "Bench Press" })]);
    expect(ledger.resolve("a", BENCH, visible)).toBe(exerciseId(5));
    expect(ledger.get("a")).toEqual({ id: exerciseId(5), nameKey: BENCH });
    expect(ledger.size).toBe(1);
    // The third attempt reuses it while it is still visible, whatever else the catalog now holds by that name.
    ledger.startAttempt([]);
    const later = catalogNameIndex([makeExercise({ id: exerciseId(6), name: "Bench Press" }), makeExercise({ id: exerciseId(5), name: "Bench Press" })]);
    expect(ledger.resolve("a", BENCH, later)).toBe(exerciseId(5));
  });

  it("Review Focus 3 — a renamed card does not reuse, and on a retry a row of the new name is preferred", () => {
    const first = new CreatedExerciseLedger();
    first.record("a", exerciseId(1), BENCH);
    first.startAttempt([]);
    expect(first.resolve("a", normalizeExerciseName("Incline Press"), EMPTY)).toBeUndefined();

    const ledger = retried("a", exerciseId(1), BENCH);
    const visible = catalogNameIndex([makeExercise({ id: exerciseId(1), name: "Bench Press" }), makeExercise({ id: exerciseId(9), name: "Incline Press" })]);
    expect(ledger.resolve("a", normalizeExerciseName("Incline Press"), visible)).toBe(exerciseId(9));
    expect(ledger.get("a")).toEqual({ id: exerciseId(9), nameKey: normalizeExerciseName("Incline Press") });
  });

  it("a first attempt never finds by name", () => {
    const ledger = new CreatedExerciseLedger();
    ledger.startAttempt([]);
    const visible = catalogNameIndex([makeExercise({ id: exerciseId(5), name: "Bench Press" })]);
    expect(ledger.resolve("a", BENCH, visible)).toBeUndefined();
    expect(ledger.size).toBe(0);
  });

  it("Review Focus 5 / #444 — a name with no letter or digit finds only its exact name", () => {
    const ledger = new CreatedExerciseLedger();
    ledger.startAttempt([]);
    ledger.startAttempt([]);
    const visible = catalogNameIndex([makeExercise({ id: exerciseId(5), name: "- • !" })]);
    expect(ledger.resolve("a", "- • !", visible)).toBe(exerciseId(5));
    expect(ledger.resolve("b", "!", visible)).toBeUndefined();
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

describe("#444 — a name with no letter or digit, by exact name", () => {
  /** A ledger on its second attempt with nothing recorded. */
  function onRetry(): CreatedExerciseLedger {
    const ledger = new CreatedExerciseLedger();
    ledger.startAttempt([]);
    ledger.startAttempt([]);
    return ledger;
  }
  const QUESTIONS = catalogNameIndex([makeExercise({ id: exerciseId(5), name: "???" })]);

  it("a retry finds a lost '???' create by its exact name and records it", () => {
    const ledger = onRetry();
    expect(ledger.resolve("a", "???", QUESTIONS)).toBe(exerciseId(5));
    expect(ledger.get("a")!.id).toBe(exerciseId(5));
  });

  it("'!!!' never matches a '???' row, and spaces at the ends don't count but inner ones do", () => {
    const ledger = onRetry();
    expect(ledger.resolve("a", "!!!", QUESTIONS)).toBeUndefined();
    expect(ledger.resolve("b", " ??? ", QUESTIONS)).toBe(exerciseId(5));
    expect(ledger.resolve("c", "? ??", QUESTIONS)).toBeUndefined();
  });

  it("an earlier '???' create is not reused when the same key is now '!!!'", () => {
    const ledger = retried("a", exerciseId(6), "???");
    const index = catalogNameIndex([makeExercise({ id: exerciseId(6), name: "???" })]);
    expect(ledger.resolve("a", "!!!", index)).toBeUndefined();
  });

  it("a non-blank name still matches across case and punctuation", () => {
    const ledger = onRetry();
    const index = catalogNameIndex([makeExercise({ id: exerciseId(7), name: "Bench Press" })]);
    expect(ledger.resolve("a", "bench-press!", index)).toBe(exerciseId(7));
  });
});

describe("#444 code review — a blank name takes only a row that is its own", () => {
  const row = (n: number, name = "???") => makeExercise({ id: exerciseId(n), name });

  it("a row that was in the list when the first attempt began is never adopted", () => {
    const ledger = new CreatedExerciseLedger();
    ledger.startAttempt([row(8)]);
    ledger.startAttempt([row(8)]);
    expect(ledger.resolve("a", "???", catalogNameIndex([row(8)]))).toBeUndefined();
  });

  it("a row another key holds is never adopted", () => {
    const ledger = retried("a", exerciseId(1), "???");
    expect(ledger.resolve("b", "???", catalogNameIndex([row(1)]))).toBeUndefined();
  });

  it("two lost creates of '???' go one to each key, in row order", () => {
    const ledger = new CreatedExerciseLedger();
    ledger.startAttempt([]);
    ledger.startAttempt([]);
    const index = catalogNameIndex([row(1), row(2)]);
    expect(ledger.resolve("a", "???", index)).toBe(exerciseId(1));
    expect(ledger.resolve("b", "???", index)).toBe(exerciseId(2));
  });

  it("madeFor names a key's earlier create only under the same name", () => {
    const ledger = new CreatedExerciseLedger();
    ledger.record("a", exerciseId(1), "???");
    ledger.record("b", exerciseId(2), "Bench Press");
    expect(ledger.madeFor("a", "???")).toBe(exerciseId(1));
    expect(ledger.madeFor("a", "!!!")).toBeUndefined();
    expect(ledger.madeFor("b", "bench-press")).toBe(exerciseId(2));
    expect(ledger.madeFor("c", "???")).toBeUndefined();
  });
});
