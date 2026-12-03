import { describe, expect, it } from "vitest";

import { describeTitles, taggedCriteria } from "./test/acTags";

const tests = import.meta.glob(["./**/*.test.ts", "./**/*.test.tsx", "!./acTags.17-5.test.ts"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;

/**
 * Spec 17.5 AC24 (AC1-AC22; AC23 is the docs, AC25 the harness, AC26 the phone check). Only numbers written as "17.5 ACn"
 * (or "17.5 ACn, ACm") count; a title that also cites another spec's criteria does not tag 17.5's.
 */
const WANTED = Array.from({ length: 22 }, (_, i) => i + 1);

describe("17.5 AC24 — every behavioral criterion has a committed, tagged test", () => {
  it("each wanted AC appears in a describe title as '17.5 ACn'", () => {
    const tagged = taggedCriteria("17.5", describeTitles(Object.values(tests)), "strictNumbers");
    expect(WANTED.filter((n) => !tagged.has(n))).toEqual([]);
  });
});
