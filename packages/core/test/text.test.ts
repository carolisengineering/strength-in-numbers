import { describe, expect, it } from "vitest";
import {
  CONTROL_CHARS_MESSAGE,
  isControlCode,
  noControlChars,
  noControlCharsExceptWhitespace,
  stripControls,
} from "../src/dto/text.js";
import { CreateWorkoutSchema } from "../src/dto/workout.js";
import { cleanLine, cleanNotes } from "../src/hevy/importText.js";

/** Refactor PR 2b — one control-character rule for every name, note and import text. */
describe("isControlCode", () => {
  it.each([
    [0x00, true, true],
    [0x09, true, false],
    [0x0a, true, false],
    [0x0d, true, false],
    [0x1f, true, true],
    [0x20, false, false],
    [0x7f, true, true],
    [0x80, false, false],
  ])("code %i: a control in a name %s, in a note %s", (code, inName, inNote) => {
    expect(isControlCode(code, false)).toBe(inName);
    expect(isControlCode(code, true)).toBe(inNote);
  });
});

describe("the two predicates", () => {
  it("a name refuses TAB, a note keeps it; both refuse DEL", () => {
    expect(noControlChars("a\tb")).toBe(false);
    expect(noControlCharsExceptWhitespace("a\tb")).toBe(true);
    expect(noControlChars("a\u007fb")).toBe(false);
    expect(noControlCharsExceptWhitespace("a\u007fb")).toBe(false);
  });

  it("a title is refused with the shared message, a note keeps a newline", () => {
    const base = { clientGeneratedId: "0190f6c2-0000-7000-8000-000000000001", startedAt: "2026-12-01T10:00:00.000Z", tzOffsetMinutes: 0 };
    const title = CreateWorkoutSchema.safeParse({ ...base, title: "Leg\tday" });
    expect(title.success).toBe(false);
    expect(title.error?.issues.map((i) => i.message)).toContain(CONTROL_CHARS_MESSAGE);
    expect(CreateWorkoutSchema.safeParse({ ...base, notes: "line one\nline two" }).success).toBe(true);
  });
});

describe("stripControls", () => {
  const mixed = "\u0001a\tb\nc\rd\u007fe\u001f";
  it("removes every control from a line and keeps TAB / LF / CR in a note, as the import does", () => {
    expect(stripControls(mixed, false)).toBe("abcde");
    expect(stripControls(mixed, true)).toBe("a\tb\nc\rde");
    expect(cleanLine(mixed, 100).value).toBe("abcde");
    expect(cleanNotes(mixed, 100).value).toBe("a\tb\nc\rde");
  });
});

it("the message is today's literal", () => {
  expect(CONTROL_CHARS_MESSAGE).toBe("control characters not allowed");
});
