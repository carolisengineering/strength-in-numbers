import { describe, expect, it } from "vitest";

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

  it("minor 1008: startCreate opens create, clears the error, and keeps the card's draft over the one sent", () => {
    let s = matchReducer({}, { type: "setError", id: A, error: "Earlier failure." });
    s = matchReducer(s, { type: "startCreate", id: A, draft: draft("Bench Press") });
    expect(cardOf(s, A)).toEqual({ mode: "create", search: "", error: "", draft: draft("Bench Press") });

    // Review Focus 4: the draft is built at every tap now; an edited one survives a second Create.
    s = matchReducer(s, { type: "editDraft", id: A, draft: draft("My Bench") });
    s = matchReducer(s, { type: "setMode", id: A, mode: "choose" });
    s = matchReducer(s, { type: "startCreate", id: A, draft: draft("Bench Press") });
    expect(cardOf(s, A).draft).toEqual(draft("My Bench"));
  });

  it("editDraft takes the whole next draft", () => {
    let s = matchReducer({}, { type: "startCreate", id: A, draft: draft("Bench Press") });
    s = matchReducer(s, { type: "editDraft", id: A, draft: { ...draft("Bench"), hevyType: "reps_only" } });
    expect(cardOf(s, A).draft).toEqual({ ...draft("Bench"), hevyType: "reps_only" });
  });

  it("Review Focus 1: Change and Back reset neither the search nor the edited draft (minor 1001)", () => {
    let s = matchReducer({}, { type: "setMode", id: A, mode: "pick" });
    s = matchReducer(s, { type: "setSearch", id: A, search: "press" });
    s = matchReducer(s, { type: "setMode", id: A, mode: "choose" }); // Back, or Change
    s = matchReducer(s, { type: "startCreate", id: A, draft: draft("Bench Press") });
    s = matchReducer(s, { type: "editDraft", id: A, draft: draft("Edited") });
    s = matchReducer(s, { type: "setMode", id: A, mode: "choose" }); // Back
    s = matchReducer(s, { type: "setMode", id: A, mode: "pick" });
    expect(cardOf(s, A).search).toBe("press");
    s = matchReducer(s, { type: "startCreate", id: A, draft: draft("Bench Press") });
    expect(cardOf(s, A).draft).toEqual(draft("Edited"));
  });

  it("an error is kept whatever the mode (minor 1000)", () => {
    let s = matchReducer({}, { type: "setError", id: A, error: "Couldn't reach Hevy." });
    for (const mode of ["pick", "create", "choose"] as const) {
      s = matchReducer(s, { type: "setMode", id: A, mode });
      expect(cardOf(s, A).error).toBe("Couldn't reach Hevy.");
    }
  });

  it("Review Focus 2 (minor 259): createUnsure holds the draft that was sent, apart from the editable one", () => {
    let s = matchReducer({}, { type: "startCreate", id: A, draft: draft("Bench Press") });
    s = matchReducer(s, { type: "createUnsure", id: A, sent: draft("Bench Press"), error: "Not sure." });
    expect(cardOf(s, A)).toMatchObject({ mode: "create", error: "Not sure.", unsure: draft("Bench Press") });
    s = matchReducer(s, { type: "editDraft", id: A, draft: draft("Something else") });
    expect(cardOf(s, A).unsure).toEqual(draft("Bench Press"));
    expect(cardOf(s, A).draft).toEqual(draft("Something else"));
  });

  it("createLimited shows the error and sends the card back to choose, keeping its draft", () => {
    let s = matchReducer({}, { type: "startCreate", id: A, draft: draft("Bench Press") });
    s = matchReducer(s, { type: "createLimited", id: A, error: "Hevy's limit." });
    expect(cardOf(s, A)).toEqual({ mode: "choose", search: "", error: "Hevy's limit.", draft: draft("Bench Press") });
  });
});

describe("minor 1106 — the check's failure line", () => {
  it("minor 1106: setCheckFailure sets it on its card only; setMode clears it; the error is untouched", () => {
    let s = matchReducer({}, { type: "setError", id: A, error: "Not sure." });
    s = matchReducer(s, { type: "setCheckFailure", id: A, failure: "Couldn't reach Hevy." });
    expect(cardOf(s, A)).toMatchObject({ error: "Not sure.", checkFailure: "Couldn't reach Hevy." });
    expect(cardOf(s, B)).toBe(INITIAL_CARD);
    s = matchReducer(s, { type: "setMode", id: A, mode: "choose" });
    expect(cardOf(s, A).checkFailure).toBeUndefined();
    expect(cardOf(s, A).error).toBe("Not sure.");
  });
});

describe("minor 1002 — the initial card is read-only", () => {
  it("minor 1002: INITIAL_CARD and what cardOf returns can't be written, by type or at run time", () => {
    expect(() => {
      // @ts-expect-error minor 1002: the shared initial card is read-only
      INITIAL_CARD.error = "x";
    }).toThrow(TypeError);
    expect(() => {
      // @ts-expect-error minor 1002: what cardOf returns is read-only
      cardOf({}, A).mode = "pick";
    }).toThrow(TypeError);
  });
});

describe("minor 1104 — opening Create keeps an unsure card's reason", () => {
  it("minor 1104: startCreate keeps the error while the card is unsure", () => {
    let s = matchReducer({}, { type: "createUnsure", id: A, sent: draft("Bench Press"), error: "Not sure." });
    s = matchReducer(s, { type: "setMode", id: A, mode: "choose" });
    s = matchReducer(s, { type: "startCreate", id: A, draft: draft("Bench Press") });
    expect(cardOf(s, A)).toMatchObject({ mode: "create", error: "Not sure.", unsure: draft("Bench Press") });
  });
});
