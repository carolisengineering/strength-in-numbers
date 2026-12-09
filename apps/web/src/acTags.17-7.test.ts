import { describe, expect, it } from "vitest";

import { describeTitles, taggedCriteria } from "./test/acTags";

const tests = import.meta.glob(["./**/*.test.ts", "./**/*.test.tsx", "!./acTags.17-7.test.ts"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;

/**
 * Spec 17.7 AC26: AC1, AC3–AC21, AC23 and AC24. The rest are not unit tests: AC2 and AC22 are the screenshot harness
 * (the harness's "segmented widths" and "card and more" steps, whose report arrays are `segments` and `cardDeclutter`;
 * jsdom has no layout; AC16 is also measured there, beside its unit test),
 * AC25 is the docs, AC26 is this scan, and AC27–AC28 are the shots and the phone check. Only numbers written as
 * "17.7 ACn" (or "17.7 ACn, ACm") in a describe title count; a title that cites another spec's criteria does not tag 17.7's.
 */
const WANTED = [1, ...Array.from({ length: 19 }, (_, k) => k + 3), 23, 24];

describe("17.7 AC26 — every behavioral criterion has a committed, tagged test", () => {
  it("each wanted AC appears in a describe title as '17.7 ACn'", () => {
    const tagged = taggedCriteria("17.7", describeTitles(Object.values(tests)), "strictNumbers");
    expect(WANTED.filter((n) => !tagged.has(n))).toEqual([]);
  });
});
