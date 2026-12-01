import { describe, expect, it } from "vitest";
import { splitSetFieldErrors } from "./setDraft";

/** Refactor PR 3a — the three set forms sort a 422's field errors with one function. */
describe("splitSetFieldErrors", () => {
  it("is empty for no errors", () => {
    expect(splitSetFieldErrors([])).toEqual({ matched: {}, unmatched: [] });
  });

  it("puts each known path on its input", () => {
    expect(
      splitSetFieldErrors([
        { path: "weight", message: "w" },
        { path: "body.reps", message: "r" },
        { path: "/distance", message: "d" },
        { path: "durationS", message: "t" },
        { path: "calories", message: "c" },
      ]),
    ).toEqual({ matched: { weight: "w", reps: "r", distance: "d", minutes: "t", calories: "c" }, unmatched: [] });
  });

  it("keeps unknown paths in order and never matches by prefix; the first message for an input wins", () => {
    expect(
      splitSetFieldErrors([
        { path: "rpe", message: "first unknown" },
        { path: "weightUnit", message: "unit" },
        { path: "weights", message: "second unknown" },
        { path: "weight", message: "later weight" },
      ]),
    ).toEqual({ matched: { weight: "unit" }, unmatched: ["first unknown", "second unknown"] });
  });
});
