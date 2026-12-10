import { normalizeExerciseName } from "@sin/core";
import { describe, expect, it } from "vitest";

import { exerciseId, makeExercise } from "../../test/catalogFixtures";
import { CreatedExerciseLedger, type LedgerAttempt } from "./createdExerciseLedger";
import { catalogNameIndex } from "./nameIndex";

const EMPTY = catalogNameIndex([]);
const BENCH = normalizeExerciseName("Bench Press");

/** A ledger whose first attempt recorded `key` → `id` under `nameKey`, and its second attempt. */
function retried(key: string, id: string, nameKey: string): { ledger: CreatedExerciseLedger; attempt: LedgerAttempt } {
  const ledger = new CreatedExerciseLedger();
  ledger.startAttempt([]);
  ledger.record(key, id, nameKey);
  return { ledger, attempt: ledger.startAttempt([]) };
}

describe("Refactor PR 9 — what an earlier Save created (Spec 10.4 AC31–AC33, Spec 20.0 AC29)", () => {
  it("the first attempt is not a retry, and every later one is", () => {
    const ledger = new CreatedExerciseLedger();
    expect(ledger.startAttempt([]).retry).toBe(false);
    expect(ledger.startAttempt([]).retry).toBe(true);
    expect(ledger.startAttempt([]).retry).toBe(true);
  });

  // minor 923: a first attempt resolves nothing; this is the reuse rule
  it("Review Focus 1 — a retry reuses an earlier create only while its id is still visible", () => {
    const visible = catalogNameIndex([makeExercise({ id: exerciseId(1), name: "Bench Press" })]);
    const seen = retried("a", exerciseId(1), BENCH);
    expect(seen.ledger.resolve("a", BENCH, visible, seen.attempt)).toBe(exerciseId(1));
    const gone = retried("a", exerciseId(1), BENCH);
    expect(gone.ledger.resolve("a", BENCH, EMPTY, gone.attempt)).toBeUndefined();
  });

  it("Review Focus 1 — a retry whose earlier create is gone falls through to the by-name find", () => {
    const { ledger, attempt } = retried("a", exerciseId(1), BENCH);
    const visible = catalogNameIndex([makeExercise({ id: exerciseId(2), name: "bench press" })]);
    expect(ledger.resolve("a", BENCH, visible, attempt)).toBe(exerciseId(2));
    expect(ledger.get("a")).toEqual({ id: exerciseId(2), nameKey: BENCH });
  });

  it("Review Focus 2 — a retry finds a lost create by name and records it, so a third attempt reuses it", () => {
    const ledger = new CreatedExerciseLedger();
    ledger.startAttempt([]);
    const second = ledger.startAttempt([]);
    const visible = catalogNameIndex([makeExercise({ id: exerciseId(5), name: "Bench Press" })]);
    expect(ledger.resolve("a", BENCH, visible, second)).toBe(exerciseId(5));
    expect(ledger.get("a")).toEqual({ id: exerciseId(5), nameKey: BENCH });
    expect(ledger.size).toBe(1);
    // The third attempt reuses it while it is still visible, whatever else the catalog now holds by that name.
    const third = ledger.startAttempt([]);
    const later = catalogNameIndex([makeExercise({ id: exerciseId(6), name: "Bench Press" }), makeExercise({ id: exerciseId(5), name: "Bench Press" })]);
    expect(ledger.resolve("a", BENCH, later, third)).toBe(exerciseId(5));
  });

  it("Review Focus 3 — a renamed card does not reuse, and on a retry a row of the new name is preferred", () => {
    // minor 923: on a retry, since a first attempt resolves nothing
    const first = retried("a", exerciseId(1), BENCH);
    expect(first.ledger.resolve("a", normalizeExerciseName("Incline Press"), EMPTY, first.attempt)).toBeUndefined();

    const { ledger, attempt } = retried("a", exerciseId(1), BENCH);
    const visible = catalogNameIndex([makeExercise({ id: exerciseId(1), name: "Bench Press" }), makeExercise({ id: exerciseId(9), name: "Incline Press" })]);
    expect(ledger.resolve("a", normalizeExerciseName("Incline Press"), visible, attempt)).toBe(exerciseId(9));
    expect(ledger.get("a")).toEqual({ id: exerciseId(9), nameKey: normalizeExerciseName("Incline Press") });
  });

  it("a first attempt never finds by name", () => {
    const ledger = new CreatedExerciseLedger();
    const first = ledger.startAttempt([]);
    const visible = catalogNameIndex([makeExercise({ id: exerciseId(5), name: "Bench Press" })]);
    expect(ledger.resolve("a", BENCH, visible, first)).toBeUndefined();
    expect(ledger.size).toBe(0);
  });

  // minor 1094
  it("#444 — a name with no letter or digit finds only its exact name", () => {
    const ledger = new CreatedExerciseLedger();
    ledger.startAttempt([]);
    const attempt = ledger.startAttempt([]);
    const visible = catalogNameIndex([makeExercise({ id: exerciseId(5), name: "- • !" })]);
    expect(ledger.resolve("a", "- • !", visible, attempt)).toBe(exerciseId(5));
    expect(ledger.resolve("b", "!", visible, attempt)).toBeUndefined();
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

// minor 1091
describe("10.4 AC32 / 20.0 AC29 / #444 — a name with no letter or digit, by exact name", () => {
  /** A ledger with nothing recorded, and its second attempt. */
  function onRetry(): { ledger: CreatedExerciseLedger; attempt: LedgerAttempt } {
    const ledger = new CreatedExerciseLedger();
    ledger.startAttempt([]);
    return { ledger, attempt: ledger.startAttempt([]) };
  }
  const QUESTIONS = catalogNameIndex([makeExercise({ id: exerciseId(5), name: "???" })]);

  it("a retry finds a lost '???' create by its exact name and records it", () => {
    const { ledger, attempt } = onRetry();
    expect(ledger.resolve("a", "???", QUESTIONS, attempt)).toBe(exerciseId(5));
    expect(ledger.get("a")!.id).toBe(exerciseId(5));
  });

  it("'!!!' never matches a '???' row, and spaces at the ends don't count but inner ones do", () => {
    const { ledger, attempt } = onRetry();
    expect(ledger.resolve("a", "!!!", QUESTIONS, attempt)).toBeUndefined();
    expect(ledger.resolve("b", " ??? ", QUESTIONS, attempt)).toBe(exerciseId(5));
    expect(ledger.resolve("c", "? ??", QUESTIONS, attempt)).toBeUndefined();
  });

  it("an earlier '???' create is not reused when the same key is now '!!!'", () => {
    const { ledger, attempt } = retried("a", exerciseId(6), "???");
    const index = catalogNameIndex([makeExercise({ id: exerciseId(6), name: "???" })]);
    expect(ledger.resolve("a", "!!!", index, attempt)).toBeUndefined();
  });

  it("a non-blank name still matches across case and punctuation", () => {
    const { ledger, attempt } = onRetry();
    const index = catalogNameIndex([makeExercise({ id: exerciseId(7), name: "Bench Press" })]);
    expect(ledger.resolve("a", "bench-press!", index, attempt)).toBe(exerciseId(7));
  });
});

// minor 1091
describe("10.4 AC32 / 20.0 AC29 / #444 code review — a blank name takes only a row that is its own", () => {
  const row = (n: number, name = "???") => makeExercise({ id: exerciseId(n), name });

  it("a row that was in the list when the first attempt began is never adopted", () => {
    const ledger = new CreatedExerciseLedger();
    ledger.startAttempt([row(8)]);
    const attempt = ledger.startAttempt([row(8)]);
    expect(ledger.resolve("a", "???", catalogNameIndex([row(8)]), attempt)).toBeUndefined();
  });

  it("a row another key holds is never adopted", () => {
    const { ledger, attempt } = retried("a", exerciseId(1), "???");
    expect(ledger.resolve("b", "???", catalogNameIndex([row(1)]), attempt)).toBeUndefined();
  });

  it("two lost creates of '???' go one to each key, in row order", () => {
    const ledger = new CreatedExerciseLedger();
    ledger.startAttempt([]);
    const attempt = ledger.startAttempt([]);
    const index = catalogNameIndex([row(1), row(2)]);
    expect(ledger.resolve("a", "???", index, attempt)).toBe(exerciseId(1));
    expect(ledger.resolve("b", "???", index, attempt)).toBe(exerciseId(2));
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

  it("minor 1093: a recorded create that is gone on a retry falls through to an own '???' row found by its exact name", () => {
    const { ledger, attempt } = retried("a", exerciseId(1), "???");
    expect(ledger.resolve("a", "???", catalogNameIndex([row(2)]), attempt)).toBe(exerciseId(2));
    expect(ledger.get("a")!.id).toBe(exerciseId(2));
  });
});

describe("minor 1301 — resolve takes only an attempt its own ledger handed out", () => {
  it("minor 1301: a made-up attempt, or another ledger's, throws instead of skipping #444's guard", () => {
    const ledger = new CreatedExerciseLedger();
    const index = catalogNameIndex([makeExercise({ id: exerciseId(8), name: "???" })]);
    const madeUp = { retry: true } as LedgerAttempt;
    expect(() => ledger.resolve("a", "???", index, madeUp)).toThrow("an attempt this ledger did not start");
    const other = new CreatedExerciseLedger();
    other.startAttempt([]);
    const othersRetry = other.startAttempt([]);
    expect(() => ledger.resolve("a", "???", index, othersRetry)).toThrow("an attempt this ledger did not start");
    expect(ledger.size).toBe(0);
  });

  it("minor 1301: its own attempts still resolve", () => {
    const ledger = new CreatedExerciseLedger();
    ledger.startAttempt([]);
    const attempt = ledger.startAttempt([]);
    expect(ledger.resolve("a", "???", catalogNameIndex([makeExercise({ id: exerciseId(8), name: "???" })]), attempt)).toBe(exerciseId(8));
  });
});
