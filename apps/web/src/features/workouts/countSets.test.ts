import { describe, expect, it } from "vitest";

import { countSets } from "./countSets";

describe("refactor 2 PR 7 — countSets", () => {
  it("is 0 with no exercises, and with exercises that have no sets", () => {
    expect(countSets([])).toBe(0);
    expect(countSets([{ sets: [] }, { sets: [] }])).toBe(0);
  });

  it("sums the sets across every exercise, whatever their type", () => {
    expect(countSets([{ sets: [{}, {}] }, { sets: [] }, { sets: [{}, {}, {}] }])).toBe(5);
  });
});
