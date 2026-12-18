import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { makeSet } from "../../test/workoutFixtures";
import { sheetError } from "../../ui/SheetActions";
import { EDIT_COPY } from "./edit/editCopy";
import { draftForEdit, unitDefaultsFor } from "./setDraft";
import { useSetSheetForm } from "./useSetSheetForm";

const LIVE_FALLBACK = "Couldn't save the set — check the values and try again";
const EDIT_FALLBACK = EDIT_COPY.fieldsFallback["update-set"];

function renderForm(overrides: Record<string, unknown> = {}) {
  const set = makeSet(overrides);
  const initialDraft = vi.fn(() => draftForEdit(set, unitDefaultsFor("kg", "weight_reps")));
  const rendered = renderHook(() => useSetSheetForm({ initialDraft, newKey: () => "k", modality: "weight_reps" }));
  return { ...rendered, initialDraft };
}

describe("refactor 8a — useSetSheetForm, the set sheets' shared form state", () => {
  it("starts from initialDraft, called once", () => {
    const { result, rerender, initialDraft } = renderForm();
    rerender();
    expect(initialDraft).toHaveBeenCalledTimes(1);
    expect(result.current.draft.weight).toBe("60");
    expect(result.current.draft.reps).toBe("8");
    expect(result.current.parsed.ok).toBe(true);
    expect(result.current.errors).toEqual({});
    expect(result.current.formError).toBeNull();
  });

  it("shows a missing required field in errors, from parseDraft", () => {
    const { result } = renderForm();
    act(() => result.current.onChange("reps", ""));
    expect(result.current.draft.reps).toBe("");
    expect(result.current.parsed.ok).toBe(false);
    expect(result.current.errors.reps).toEqual(expect.any(String));
  });

  it("returns the delete confirm and a form id", () => {
    const { result } = renderForm();
    expect(result.current.confirm.confirming).toBe(false);
    expect(typeof result.current.confirm.failed).toBe("function");
    expect(result.current.formId).toEqual(expect.any(String));
    expect(result.current.formId.length).toBeGreaterThan(0);
  });

  describe("Review Focus 1 — a server 422", () => {
    it("puts a known path on its field and the first unknown message on the form", () => {
      const { result } = renderForm();
      act(() =>
        result.current.applyServerErrors(
          [
            { path: "body.weight", message: "Too heavy" },
            { path: "body.mystery", message: "First unknown" },
            { path: "body.other", message: "Second unknown" },
          ],
          LIVE_FALLBACK,
        ),
      );
      expect(result.current.errors.weight).toBe("Too heavy");
      expect(result.current.formError?.text).toBe("First unknown");
    });

    it("a known path alone sets no form error", () => {
      const { result } = renderForm();
      act(() => result.current.applyServerErrors([{ path: "reps", message: "Too many" }], LIVE_FALLBACK));
      expect(result.current.errors.reps).toBe("Too many");
      expect(result.current.formError).toBeNull();
    });

    it.each([
      ["live", LIVE_FALLBACK],
      ["edit", EDIT_FALLBACK],
    ])("with no field errors, the %s form shows its own fallback", (_name, fallback) => {
      const { result } = renderForm();
      act(() => result.current.applyServerErrors([], fallback));
      expect(result.current.errors).toEqual({});
      expect(result.current.formError?.text).toBe(fallback);
    });
  });

  it("Review Focus 2 — an edit after a server error clears the field messages and the form error, and still edits", () => {
    const { result } = renderForm();
    act(() =>
      result.current.applyServerErrors(
        [
          { path: "weight", message: "Too heavy" },
          { path: "mystery", message: "Unknown" },
        ],
        LIVE_FALLBACK,
      ),
    );
    act(() => result.current.setFormError(sheetError("Also this")));
    act(() => result.current.onChange("weight", "70"));
    expect(result.current.errors).toEqual({});
    expect(result.current.formError).toBeNull();
    expect(result.current.draft.weight).toBe("70");
  });
});

const TWO = [
  { path: "weight", message: "Too heavy" },
  { path: "reps", message: "Too many" },
];

describe("#414 — editing one field clears only that field's server message", () => {
  it("#414: an edit of Weight hides Weight's message and keeps Reps'", () => {
    const { result } = renderForm();
    act(() => result.current.applyServerErrors(TWO, LIVE_FALLBACK));
    act(() => result.current.onChange("weight", "70"));
    expect(result.current.errors).toEqual({ reps: "Too many" });
    expect(result.current.formError).toBeNull();
  });

  it("#414: a unit change hides its value's message", () => {
    const { result } = renderForm();
    act(() =>
      result.current.applyServerErrors(
        [
          { path: "weightUnit", message: "Pick a unit" },
          { path: "reps", message: "Too many" },
        ],
        LIVE_FALLBACK,
      ),
    );
    expect(result.current.errors.weight).toBe("Pick a unit");
    act(() => result.current.onChange("weightUnit", "lb"));
    expect(result.current.errors).toEqual({ reps: "Too many" });
    act(() => result.current.applyServerErrors([{ path: "distanceUnit", message: "Pick a unit" }], LIVE_FALLBACK));
    act(() => result.current.onChange("distanceUnit", "mi"));
    expect(result.current.errors).toEqual({});
  });

  it("#414: a second 422 shows every message again", () => {
    const { result } = renderForm();
    act(() => result.current.applyServerErrors(TWO, LIVE_FALLBACK));
    act(() => result.current.onChange("weight", "70"));
    act(() => result.current.applyServerErrors(TWO, LIVE_FALLBACK));
    expect(result.current.errors).toEqual({ weight: "Too heavy", reps: "Too many" });
  });

  it("Review Focus 1: a hidden server message gives way to the parse message", () => {
    const { result } = renderForm();
    act(() => result.current.applyServerErrors([{ path: "weight", message: "Too heavy" }], LIVE_FALLBACK));
    act(() => result.current.onChange("weight", ""));
    expect(result.current.errors.weight).toBe("Required");
  });

  it("Review Focus 2: a Time step hides Time's message; a set type change hides none", () => {
    const { result } = renderForm();
    act(() =>
      result.current.applyServerErrors(
        [
          { path: "durationS", message: "Too long" },
          { path: "reps", message: "Too many" },
        ],
        LIVE_FALLBACK,
      ),
    );
    expect(result.current.errors.minutes).toBe("Too long");
    // Minor 1295: a Time step writes both fields in one batch, as SetFields does.
    act(() => {
      result.current.onChange("minutes", "1");
      result.current.onChange("seconds", "5");
    });
    expect(result.current.errors).toEqual({ reps: "Too many" });
    act(() => result.current.applyServerErrors(TWO, LIVE_FALLBACK));
    act(() => result.current.onChange("setType", "warmup"));
    expect(result.current.errors).toEqual({ weight: "Too heavy", reps: "Too many" });
  });

  it("minor 1295: typing in Seconds alone hides Time's message", () => {
    // The Seconds field calls onChange("seconds") by itself (SetFields), so Seconds must clear what Time's message sits on.
    const { result } = renderForm();
    act(() => result.current.applyServerErrors([{ path: "durationS", message: "Too long" }], LIVE_FALLBACK));
    expect(result.current.errors.minutes).toBe("Too long");
    act(() => result.current.onChange("seconds", "5"));
    expect(result.current.errors).toEqual({});
  });
});
