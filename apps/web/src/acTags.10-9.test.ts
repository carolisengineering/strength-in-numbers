import { describe, expect, it } from "vitest";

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

  it("AC1–AC11 each appear in a describe title that names Spec 10.9", () => {
    const tagged = new Set<number>();
    for (const source of Object.values(tests)) {
      for (const title of source.matchAll(/describe\(\s*(["'`])(10\.9 AC(?:(?!\1)[\s\S])*)\1/g)) {
        for (const ac of title[2]!.matchAll(/AC(\d+)/g)) tagged.add(Number(ac[1]));
      }
    }
    const wanted = Array.from({ length: 11 }, (_, i) => i + 1);
    expect(wanted.filter((n) => !tagged.has(n))).toEqual([]);
  });
});
