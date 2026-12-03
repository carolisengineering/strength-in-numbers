import { describe, expect, it } from "vitest";

import { describeTitles, taggedCriteria } from "./test/acTags";

const tests = import.meta.glob(["./**/*.test.ts", "./**/*.test.tsx", "!./acTags.10-10.test.ts"], {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

describe("10.10 AC8 — every behavioral criterion has a committed, tagged test", () => {
  // AC7 is the docs (DESIGN.md, the backlog, the README row, Spec 10.0's pointer); AC8 is this file; AC9 is the
  // owner's phone check.
  it("AC1–AC6 each appear in a describe title that names Spec 10.10", () => {
    const tagged = taggedCriteria("10.10", describeTitles(Object.values(tests)), "anchored");
    const wanted = Array.from({ length: 6 }, (_, i) => i + 1);
    expect(wanted.filter((n) => !tagged.has(n))).toEqual([]);
  });
});
