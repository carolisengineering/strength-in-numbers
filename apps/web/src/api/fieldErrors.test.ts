import { describe, expect, it } from "vitest";

import { placeFieldErrors } from "./fieldErrors";

type Field = "displayName" | "weightUnit";
const wholePath = (path: string): Field | null => (path === "displayName" || path === "weightUnit" ? path : null);

type CatalogField = "name" | "secondaryMuscleIds";
const firstSegment = (path: string): CatalogField | null => {
  const head = path.split(".")[0] ?? "";
  return head === "name" || head === "secondaryMuscleIds" ? head : null;
};

const FALLBACK = "Some of these values were not accepted.";

describe("refactor PR 5 — placeFieldErrors", () => {
  it("puts each message under its field, the first message per field winning", () => {
    expect(
      placeFieldErrors(
        [
          { path: "displayName", message: "Too long." },
          { path: "displayName", message: "Second." },
          { path: "weightUnit", message: "Pick one." },
        ],
        wholePath,
      ),
    ).toEqual({ fieldErrors: { displayName: "Too long.", weightUnit: "Pick one." }, formError: null });
  });

  it("sends a path the form doesn't know to the form error, joined in order", () => {
    expect(
      placeFieldErrors(
        [
          { path: "displayName", message: "Too long." },
          { path: "timezone", message: "Unknown zone." },
          { path: "", message: "Bad body." },
        ],
        wholePath,
      ),
    ).toEqual({ fieldErrors: { displayName: "Too long." }, formError: "Unknown zone. Bad body." });
  });

  it("a 422 with no field errors gives today's fallback sentence", () => {
    expect(placeFieldErrors([], wholePath)).toEqual({ fieldErrors: {}, formError: FALLBACK });
    expect(placeFieldErrors([], firstSegment)).toEqual({ fieldErrors: {}, formError: FALLBACK });
  });

  it("an unplaced message with empty text still gives the fallback", () => {
    expect(placeFieldErrors([{ path: "x", message: "" }], wholePath)).toEqual({ fieldErrors: {}, formError: FALLBACK });
  });

  it("a first-segment fieldOf places a nested path; the whole-path one does not", () => {
    const errors = [{ path: "secondaryMuscleIds.0", message: "Unknown muscle." }];
    expect(placeFieldErrors(errors, firstSegment)).toEqual({ fieldErrors: { secondaryMuscleIds: "Unknown muscle." }, formError: null });
    expect(placeFieldErrors([{ path: "displayName.0", message: "Nested." }], wholePath)).toEqual({ fieldErrors: {}, formError: "Nested." });
  });
});
