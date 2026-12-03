import { describe, expect, it } from "vitest";

import { describeTitles, taggedCriteria } from "./test/acTags";

const tests = import.meta.glob(["./**/*.test.ts", "./**/*.test.tsx", "!./acTags.17-8.test.ts"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;

/**
 * Spec 17.8 AC22: AC3–AC9 (Phase A) and AC11–AC19 (Phase B). AC1, AC2, AC10 and AC20 are the screenshot harness's
 * measurements (AC1 and AC10 also have source scans), AC21 the docs, AC23 the captures, AC24 the phone check. Only
 * numbers written as "17.8 ACn" (or "17.8 ACn, ACm") count; a title that also cites another spec's criteria does not
 * tag 17.8's.
 */
const WANTED = [3, 4, 5, 6, 7, 8, 9, 11, 12, 13, 14, 15, 16, 17, 18, 19];

describe("17.8 AC22 — every behavioral criterion has a committed, tagged test", () => {
  it("each wanted AC appears in a describe title as '17.8 ACn'", () => {
    const tagged = taggedCriteria("17.8", describeTitles(Object.values(tests)), "strictNumbers");
    expect(WANTED.filter((n) => !tagged.has(n))).toEqual([]);
  });
});
