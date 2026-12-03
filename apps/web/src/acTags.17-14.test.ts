import { describe, expect, it } from "vitest";

import { describeTitles, taggedCriteria } from "./test/acTags";

const tests = import.meta.glob(["./**/*.test.ts", "./**/*.test.tsx", "!./acTags.17-14.test.ts"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;

/**
 * Spec 17.14 AC14 (AC1–AC4, AC7, AC11; AC5 also has a DOM-order test). AC5, AC6 and AC8–AC10 are the screenshot
 * harness's measurements (`layoutChecks`, `panelChecks`, the zoom pass), AC12 is CI's token check, AC13 the docs and
 * AC15 the owner's phone check. Only numbers written as "17.14 ACn" (or "17.14 ACn, ACm") count; a title that also cites
 * another spec's criteria does not tag 17.14's.
 */
const WANTED = ["1", "2", "3", "4", "5", "7", "11"];

describe("17.14 AC14 — every behavioral criterion has a committed, tagged test", () => {
  it("each wanted AC appears in a describe title as '17.14 ACn'", () => {
    const tagged = taggedCriteria("17.14", describeTitles(Object.values(tests)), "strict");
    expect(WANTED.filter((n) => !tagged.has(n))).toEqual([]);
  });
});
