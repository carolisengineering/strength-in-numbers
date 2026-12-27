import { describe, expect, it } from "vitest";

import { describeTitles, taggedCriteria } from "./test/acTags";

const tests = import.meta.glob(["./**/*.test.ts", "./**/*.test.tsx", "!./acTags.13-2.test.ts"], { query: "?raw", import: "default", eager: true }) as Record<
  string,
  string
>;

/**
 * Spec 13.2 Phase B: AC19–AC27 are the web's. AC28 (the bundle) is CI's `assert:bundle-budget`, AC29 (the dashboard)
 * the API's `ops-grafana.test.ts`, AC30 the docs and AC31 the owner's check. Only "13.2 ACn" in a describe title counts.
 */
const WANTED = [19, 20, 21, 22, 23, 24, 25, 26, 27];

describe("13.2 Phase B — every web criterion has a committed, tagged test", () => {
  it("each wanted AC appears in a describe title as '13.2 ACn'", () => {
    const tagged = taggedCriteria("13.2", describeTitles(Object.values(tests)), "strictNumbers");
    expect(WANTED.filter((n) => !tagged.has(n))).toEqual([]);
  });
});
