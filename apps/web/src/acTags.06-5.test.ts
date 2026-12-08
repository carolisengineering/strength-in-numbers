import { describe, expect, it } from "vitest";

import { describeTitles, taggedCriteria } from "./test/acTags";

const tests = import.meta.glob(["./**/*.test.ts", "./**/*.test.tsx", "!./acTags.06-5.test.ts"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;

describe("06.5 AC27 — every behavioral criterion has a committed, tagged test", () => {
  // AC26 is the CI gate (coverage thresholds) plus review of the doc diffs; AC27 is this scan.
  it("AC1–AC25 each appear in a describe title as '06.5 ACn'", () => {
    const tagged = taggedCriteria("06.5", describeTitles(Object.values(tests)), "strict");
    const missing = Array.from({ length: 25 }, (_, i) => i + 1).filter((n) => !tagged.has(String(n)));
    expect(missing).toEqual([]);
  });
});
