import { describe, expect, it } from "vitest";

import { describeTitles, taggedCriteria } from "./test/acTags";

// The web's tests, and the core test of the pure mapping (AC2, AC4 and AC10 are proven only there).
const tests = import.meta.glob(["./**/*.test.ts", "./**/*.test.tsx", "!./acTags.10-9.test.ts", "../../../packages/core/test/workoutRoutine.test.ts"], {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

describe("10.9 AC13 — every behavioral criterion has a committed, tagged test", () => {
  // AC12 is the docs (DESIGN.md, the backlog, the README row); AC13 is this file; AC14 is the owner's phone check.
  it("reads the core mapping's test as well as the web's", () => {
    expect(Object.keys(tests).some((path) => path.endsWith("packages/core/test/workoutRoutine.test.ts"))).toBe(true);
  });

  it("AC1–AC11 each appear in a describe title as '10.9 ACn'", () => {
    const tagged = taggedCriteria("10.9", describeTitles(Object.values(tests)), "strict");
    const wanted = Array.from({ length: 11 }, (_, i) => i + 1);
    expect(wanted.filter((n) => !tagged.has(String(n)))).toEqual([]);
  });
});
