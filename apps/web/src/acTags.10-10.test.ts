import { describe, expect, it } from "vitest";

const tests = import.meta.glob(["./**/*.test.ts", "./**/*.test.tsx", "!./acTags.10-10.test.ts"], {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

describe("10.10 AC8 — every behavioral criterion has a committed, tagged test", () => {
  // AC7 is the docs (DESIGN.md, the backlog, the README row, Spec 10.0's pointer); AC8 is this file; AC9 is the
  // owner's phone check.
  it("AC1–AC6 each appear in a describe title that names Spec 10.10", () => {
    const tagged = new Set<number>();
    for (const source of Object.values(tests)) {
      for (const title of source.matchAll(/describe\(\s*(["'`])(10\.10 AC(?:(?!\1)[\s\S])*)\1/g)) {
        for (const ac of title[2]!.matchAll(/AC(\d+)/g)) tagged.add(Number(ac[1]));
      }
    }
    const wanted = Array.from({ length: 6 }, (_, i) => i + 1);
    expect(wanted.filter((n) => !tagged.has(n))).toEqual([]);
  });
});
