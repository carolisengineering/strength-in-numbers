import { describe, expect, it } from "vitest";
import { importsOf, readSource, stripTsComments } from "../../test/sourceScan";
import { EDIT_COPY } from "./edit/editCopy";
import { MESSAGES, OFFLINE_TEXT, unsavedMessage } from "./messages";

describe("06.5 AC22 — copy is static", () => {
  it("every message is a plain string constant", () => {
    for (const value of Object.values(MESSAGES)) expect(typeof value).toBe("string");
  });
  it("the formatter takes one argument of two integers and emits digits for nothing else", () => {
    const text = unsavedMessage({ sets: 3, notes: 0 });
    expect(text.replace(/\D/g, "")).toBe("3");
    expect(unsavedMessage.length).toBe(1);
  });
});

describe("10.7 AC39 — wording with timer entries", () => {
  it.each([
    [{ sets: 2, notes: 0, timerEntries: 1 }, "2 sets and 1 timer entry haven't saved. If you sign out now they'll be lost."],
    [{ sets: 0, notes: 0, timerEntries: 1 }, "1 timer entry hasn't saved. If you sign out now it'll be lost."],
    [{ sets: 0, notes: 0, timerEntries: 3 }, "3 timer entries haven't saved. If you sign out now they'll be lost."],
    [{ sets: 2, notes: 1, timerEntries: 3 }, "2 sets, 1 note and 3 timer entries haven't saved. If you sign out now they'll be lost."],
    [{ sets: 0, notes: 2, timerEntries: 1 }, "2 notes and 1 timer entry haven't saved. If you sign out now they'll be lost."],
    [{ sets: 2, notes: 1, timerEntries: 0 }, "2 sets and 1 note haven't saved. If you sign out now they'll be lost."],
  ])("%j", (unsaved, expected) => {
    expect(unsavedMessage(unsaved)).toBe(expected);
  });
});

describe("06.5 AC24 — wording for sets, notes and both", () => {
  it.each([
    [{ sets: 1, notes: 0 }, "1 set hasn't saved. If you sign out now it'll be lost."],
    [{ sets: 3, notes: 0 }, "3 sets haven't saved. If you sign out now they'll be lost."],
    [{ sets: 0, notes: 1 }, "1 note hasn't saved. If you sign out now it'll be lost."],
    [{ sets: 0, notes: 2 }, "2 notes haven't saved. If you sign out now they'll be lost."],
    [{ sets: 2, notes: 1 }, "2 sets and 1 note haven't saved. If you sign out now they'll be lost."],
    [{ sets: 1, notes: 2 }, "1 set and 2 notes haven't saved. If you sign out now they'll be lost."],
  ])("%j", (unsaved, expected) => {
    expect(unsavedMessage(unsaved)).toBe(expected);
  });
});

describe("minor 870 — one offline sentence for the live and edit screens", () => {
  it("minor 870: it lives in workouts/messages, and both screens read it there", () => {
    expect(OFFLINE_TEXT).toBe("You're offline — try again when you have signal");
    expect(EDIT_COPY.offline).toBe(OFFLINE_TEXT);

    expect(stripTsComments(readSource(import.meta.url, "./edit/editCopy.ts"))).toMatch(/offline: OFFLINE_TEXT\b/);

    const live = stripTsComments(readSource(import.meta.url, "./ActiveSession.tsx"));
    expect(live).not.toContain("EDIT_COPY.offline");
    expect(live).not.toContain("OFFLINE_MESSAGE");
    expect(importsOf(live).some((i) => i.spec === "./messages" && !i.typeOnly && i.names.includes("OFFLINE_TEXT"))).toBe(true);
  });
});
