import { describe, expect, it } from "vitest";

import { describeTitles, taggedCriteria } from "./test/acTags";

const tests = import.meta.glob(["./**/*.test.ts", "./**/*.test.tsx", "!./acTags.10-8.test.ts"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;

describe("10.8 AC15 — every behavioral criterion has a committed, tagged test", () => {
  // AC14 is the docs (DESIGN.md, the backlog, Spec 10.1's pointer); AC15 is this file; AC16 is the owner's phone check.
  it("AC1–AC13 each appear in a describe title that names Spec 10.8", () => {
    const tagged = taggedCriteria("10.8", describeTitles(Object.values(tests)), "anchored");
    const wanted = Array.from({ length: 13 }, (_, i) => i + 1);
    expect(wanted.filter((n) => !tagged.has(n))).toEqual([]);
  });
});
