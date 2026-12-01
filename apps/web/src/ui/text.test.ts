import { describe, expect, it } from "vitest";
import { joinList, plural } from "./text";

/** Refactor PR 3a — one `plural` and one "A, B and C" join for the whole app. */
describe("plural", () => {
  it("uses the one form only for exactly one; zero takes the many form", () => {
    expect(plural(0, "set", "sets")).toBe("0 sets");
    expect(plural(1, "set", "sets")).toBe("1 set");
    expect(plural(2, "set", "sets")).toBe("2 sets");
    expect(plural(1, "timer entry", "timer entries")).toBe("1 timer entry");
  });
});

describe("joinList", () => {
  it('joins one, two and three items as "A", "A and B", "A, B and C" (no Oxford comma)', () => {
    expect(joinList(["A"])).toBe("A");
    expect(joinList(["A", "B"])).toBe("A and B");
    expect(joinList(["A", "B", "C"])).toBe("A, B and C");
    expect(joinList(["A", "B", "C", "D"])).toBe("A, B, C and D");
  });

  it("is empty for no items", () => {
    expect(joinList([])).toBe("");
  });
});
