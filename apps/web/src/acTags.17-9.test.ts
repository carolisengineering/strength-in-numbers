import { describe, expect, it } from "vitest";

import { describeTitles, taggedCriteria } from "./test/acTags";

const tests = import.meta.glob(["./**/*.test.ts", "./**/*.test.tsx", "!./acTags.17-9.test.ts"], {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

describe("17.9 AC31 — every behavioral Phase A and Phase B criterion has a tagged test", () => {
  // AC1, AC2 are Phase 0 (the mockup and the decision). AC3, AC4, AC6, AC7, AC15, AC16 and AC19 are the screens
  // harness's (its dock rules, `dockRules.mjs`: jsdom has no layout, §10), though some also have unit tests. AC21–AC29
  // are Phase B's (the edit in the dock); AC30 is the docs, AC31 this file, AC32 the screens run, AC33 the owner's phone check.
  it("AC5, AC8–AC14, AC17, AC18 and AC20 each appear in a describe title as '17.9 ACn'", () => {
    const tagged = taggedCriteria("17.9", describeTitles(Object.values(tests)), "strict");
    const wanted = ["5", "8", "9", "10", "11", "12", "13", "14", "17", "18", "20"];
    expect(wanted.filter((n) => !tagged.has(n))).toEqual([]);
  });

  it("AC21–AC29 each appear in a describe title as '17.9 ACn'", () => {
    const tagged = taggedCriteria("17.9", describeTitles(Object.values(tests)), "strict");
    const wanted = ["21", "22", "23", "24", "25", "26", "27", "28", "29"];
    expect(wanted.filter((n) => !tagged.has(n))).toEqual([]);
  });
});
