import { describe, expect, it, vi } from "vitest";

import { cardOf, INITIAL_CARD, matchReducer, type CreateDraft, type MatchState } from "./exportPairing";

const draft = (title: string): CreateDraft => ({ title, hevyType: "weight_reps", primaryMuscle: null, otherMuscles: [], equipment: null });
const A = "ex-a";
const B = "ex-b";

describe("Match for Hevy's card state (refactor PR 14b): matchReducer", () => {
  it("a missing card reads as the initial state: choose, no search, no draft, no error, not unsure", () => {
    expect(cardOf({}, A)).toEqual({ mode: "choose", search: "", error: "" });
    expect(cardOf({}, A)).toBe(INITIAL_CARD);
    expect(cardOf({}, A).draft).toBeUndefined();
    expect(cardOf({}, A).unsure).toBeUndefined();
  });

  it("setMode, setSearch, setError and setUnsure change only their own field of their own card", () => {
    let s: MatchState = {};
    s = matchReducer(s, { type: "setMode", id: A, mode: "pick" });
    s = matchReducer(s, { type: "setSearch", id: A, search: "bench" });
    s = matchReducer(s, { type: "setError", id: A, error: "Hevy refused it." });
    s = matchReducer(s, { type: "setUnsure", id: A, unsure: draft("Sent") });
    expect(cardOf(s, A)).toEqual({ mode: "pick", search: "bench", error: "Hevy refused it.", unsure: draft("Sent") });
    expect(cardOf(s, B)).toBe(INITIAL_CARD);
    s = matchReducer(s, { type: "setUnsure", id: A, unsure: undefined });
    expect(cardOf(s, A).unsure).toBeUndefined();
  });

  it("returns a new object for each change and leaves the old one alone", () => {
    const before: MatchState = {};
    const after = matchReducer(before, { type: "setMode", id: A, mode: "pick" });
    expect(after).not.toBe(before);
    expect(before).toEqual({});
  });

  it("startCreate opens create, clears the error and makes the draft lazily, only the first time", () => {
    const initial = vi.fn(() => draft("Bench Press"));
    let s = matchReducer({}, { type: "setError", id: A, error: "Earlier failure." });
    s = matchReducer(s, { type: "startCreate", id: A, initial });
    expect(cardOf(s, A)).toEqual({ mode: "create", search: "", error: "", draft: draft("Bench Press") });
    expect(initial).toHaveBeenCalledTimes(1);

    s = matchReducer(s, { type: "editDraft", id: A, draft: draft("My Bench") });
    s = matchReducer(s, { type: "setMode", id: A, mode: "choose" });
    s = matchReducer(s, { type: "startCreate", id: A, initial });
    expect(initial).toHaveBeenCalledTimes(1);
    expect(cardOf(s, A).draft).toEqual(draft("My Bench"));
  });

  it("editDraft takes the whole next draft", () => {
    let s = matchReducer({}, { type: "startCreate", id: A, initial: () => draft("Bench Press") });
    s = matchReducer(s, { type: "editDraft", id: A, draft: { ...draft("Bench"), hevyType: "reps_only" } });
    expect(cardOf(s, A).draft).toEqual({ ...draft("Bench"), hevyType: "reps_only" });
  });

  it("Review Focus 1: Change, Cancel and a pick reset neither the search nor the edited draft", () => {
    let s = matchReducer({}, { type: "setMode", id: A, mode: "pick" });
    s = matchReducer(s, { type: "setSearch", id: A, search: "press" });
    s = matchReducer(s, { type: "setMode", id: A, mode: "choose" }); // Cancel (or Change, or a pick's Change later)
    s = matchReducer(s, { type: "startCreate", id: A, initial: () => draft("Bench Press") });
    s = matchReducer(s, { type: "editDraft", id: A, draft: draft("Edited") });
    s = matchReducer(s, { type: "setMode", id: A, mode: "choose" }); // Cancel
    s = matchReducer(s, { type: "setMode", id: A, mode: "pick" });
    expect(cardOf(s, A).search).toBe("press");
    s = matchReducer(s, { type: "startCreate", id: A, initial: () => draft("Bench Press") });
    expect(cardOf(s, A).draft).toEqual(draft("Edited"));
  });

  it("an error is kept whatever the mode", () => {
    let s = matchReducer({}, { type: "setError", id: A, error: "Couldn't reach Hevy." });
    for (const mode of ["pick", "choose"] as const) {
      s = matchReducer(s, { type: "setMode", id: A, mode });
      expect(cardOf(s, A).error).toBe("Couldn't reach Hevy.");
    }
  });

  it("Review Focus 2 (minor 259): createUnsure holds the draft that was sent, apart from the editable one", () => {
    let s = matchReducer({}, { type: "startCreate", id: A, initial: () => draft("Bench Press") });
    s = matchReducer(s, { type: "createUnsure", id: A, sent: draft("Bench Press"), error: "Not sure." });
    expect(cardOf(s, A)).toMatchObject({ mode: "create", error: "Not sure.", unsure: draft("Bench Press") });
    s = matchReducer(s, { type: "editDraft", id: A, draft: draft("Something else") });
    expect(cardOf(s, A).unsure).toEqual(draft("Bench Press"));
    expect(cardOf(s, A).draft).toEqual(draft("Something else"));
  });

  it("createLimited shows the error and sends the card back to choose, keeping its draft", () => {
    let s = matchReducer({}, { type: "startCreate", id: A, initial: () => draft("Bench Press") });
    s = matchReducer(s, { type: "createLimited", id: A, error: "Hevy's limit." });
    expect(cardOf(s, A)).toEqual({ mode: "choose", search: "", error: "Hevy's limit.", draft: draft("Bench Press") });
  });
});
