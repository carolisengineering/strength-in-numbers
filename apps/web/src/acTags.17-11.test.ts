import { describe, expect, it } from "vitest";

import { describeTitles, taggedCriteria } from "./test/acTags";

const tests = import.meta.glob(["./**/*.test.ts", "./**/*.test.tsx", "!./acTags.17-11.test.ts"], { query: "?raw", import: "default", eager: true }) as Record<
  string,
  string
>;

/**
 * Spec 17.11 AC23: AC1, AC3–AC10 (Phase A) and AC11–AC20 (Phase B). AC2 and AC10's box are harness measurements
 * (`capture.mjs`'s `exercisePage`), as are Move's focus in a real browser and the rows' widths (`planRows`). AC21 has
 * no behavior: CI's `assert:css-tokens` and `roles.test.ts` prove it. AC22 is the docs, AC24 the screenshots and AC25
 * the phone check. Only numbers written as "17.11 ACn" (or "17.11 ACn, ACm") count.
 */
const WANTED = [1, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20];

describe("17.11 AC23 — every behavioral criterion has a committed, tagged test", () => {
  it("each wanted AC appears in a describe title as '17.11 ACn'", () => {
    const tagged = taggedCriteria("17.11", describeTitles(Object.values(tests)), "strictNumbers");
    expect(WANTED.filter((n) => !tagged.has(n))).toEqual([]);
  });
});
