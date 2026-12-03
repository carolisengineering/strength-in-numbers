import { describe, expect, it } from "vitest";

import { describeTitles, taggedCriteria } from "./test/acTags";

const tests = import.meta.glob(["./**/*.test.ts", "./**/*.test.tsx", "!./acTags.17-10.test.ts"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;

/**
 * Spec 17.10 AC21 (AC1-AC18; AC19 is the screenshot harness, AC20 the
 * docs, AC22 the phone check). Only numbers written as "17.10 ACn" (or "17.10 ACn, ACm") count.
 */
const WANTED = Array.from({ length: 18 }, (_, i) => i + 1);

describe("17.10 AC21 — every behavioral criterion has a committed, tagged test", () => {
  it("each wanted AC appears in a describe title as '17.10 ACn'", () => {
    const tagged = taggedCriteria("17.10", describeTitles(Object.values(tests)), "strictNumbers");
    expect(WANTED.filter((n) => !tagged.has(n))).toEqual([]);
  });
});
