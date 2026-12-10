import { normalizeExerciseName } from "@sin/core";
import { describe, expect, it } from "vitest";

import { exerciseId, makeExercise } from "../../test/catalogFixtures";
import { catalogNameIndex } from "./nameIndex";

describe("Minors 193, 219, 281 — the catalog name index", () => {
  it("keeps the first visible row per normalized name", () => {
    const first = makeExercise({ id: exerciseId(1), name: "Bench Press" });
    const second = makeExercise({ id: exerciseId(2), name: "bench  press" });
    expect(catalogNameIndex([first, second]).byNameKey.get(normalizeExerciseName("Bench Press"))?.id).toBe(first.id);
  });
  it("leaves out a name with the empty key, but keeps its id", () => {
    const index = catalogNameIndex([makeExercise({ id: exerciseId(3), name: "- • !" })]);
    expect(index.byNameKey.size).toBe(0);
    expect(index.byId.has(exerciseId(3))).toBe(true);
  });
  it("holds every visible row's id in row order, from the same rows as its names", () => {
    const rows = [makeExercise({ id: exerciseId(1), name: "Bench Press" }), makeExercise({ id: exerciseId(3), name: "- • !" })];
    expect([...catalogNameIndex(rows).byId.keys()]).toEqual([exerciseId(1), exerciseId(3)]);
  });
  it("gives two names that normalize alike one entry", () => {
    const rows = [makeExercise({ id: exerciseId(1), name: "Bench Press" }), makeExercise({ id: exerciseId(2), name: "bench-press" })];
    const index = catalogNameIndex(rows);
    expect(index.byNameKey.size).toBe(1);
    expect(index.byId.size).toBe(2);
  });
  it("an empty list gives two empty maps", () => {
    const index = catalogNameIndex([]);
    expect(index.byId.size).toBe(0);
    expect(index.byNameKey.size).toBe(0);
  });
});

// minor 1091
describe("10.4 AC32 / 20.0 AC29 / #444 — blank names, by exact trimmed name", () => {
  it("byBlankName holds only rows whose name has no letter or digit, by trimmed name, every row in row order", () => {
    const index = catalogNameIndex([
      makeExercise({ id: exerciseId(1), name: "???" }),
      makeExercise({ id: exerciseId(2), name: " ??? " }),
      makeExercise({ id: exerciseId(3), name: "!!!" }),
      makeExercise({ id: exerciseId(4), name: "Bench Press" }),
    ]);
    expect([...index.byBlankName.keys()]).toEqual(["???", "!!!"]);
    expect(index.byBlankName.get("???")!.map((r) => r.id)).toEqual([exerciseId(1), exerciseId(2)]);
    expect([...index.byNameKey.keys()]).toEqual([normalizeExerciseName("Bench Press")]);
  });
});
