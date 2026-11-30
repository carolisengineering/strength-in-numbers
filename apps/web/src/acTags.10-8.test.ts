import { describe, expect, it } from "vitest";

const tests = import.meta.glob(["./**/*.test.ts", "./**/*.test.tsx", "!./acTags.10-8.test.ts"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;

describe("10.8 AC15 — every behavioral criterion has a committed, tagged test", () => {
  // AC14 is the docs (DESIGN.md, the backlog, Spec 10.1's pointer); AC15 is this file; AC16 is the owner's phone check.
  it("AC1–AC13 each appear in a describe title that names Spec 10.8", () => {
    const tagged = new Set<number>();
    for (const source of Object.values(tests)) {
      for (const title of source.matchAll(/describe\(\s*(["'`])(10\.8 AC(?:(?!\1)[\s\S])*)\1/g)) {
        for (const ac of title[2]!.matchAll(/AC(\d+)/g)) tagged.add(Number(ac[1]));
      }
    }
    const wanted = Array.from({ length: 13 }, (_, i) => i + 1);
    expect(wanted.filter((n) => !tagged.has(n))).toEqual([]);
  });
});
