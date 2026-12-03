import { describe, expect, it } from "vitest";

import { describeTitles, taggedCriteria } from "./test/acTags";

const tests = import.meta.glob(["./**/*.test.ts", "./**/*.test.tsx", "!./acTags.18-1.test.ts"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;

/**
 * Spec 18.1 AC38. The criteria with a unit test (§10): AC1–AC24, AC26–AC34 and AC40. AC25 and AC35 are the screens
 * harness, AC36 the CSS-token check, AC37 the whole suite, AC39 manual. Only numbers written as "18.1 ACn"
 * (or "18.1 ACn / ACm") in a describe title count.
 */
const WANTED = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 26, 27, 28, 29, 30, 31, 32, 33, 34, 40];

describe("18.1 AC38 — every unit-tested criterion has a tagged test", () => {
  it("each wanted AC appears in a describe title as '18.1 ACn'", () => {
    const tagged = taggedCriteria("18.1", describeTitles(Object.values(tests)), "strictNumbers");
    expect(WANTED.filter((n) => !tagged.has(n))).toEqual([]);
  });
});
