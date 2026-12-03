import { describe, expect, it } from "vitest";

import { describeTitles, taggedCriteria } from "./test/acTags";

const tests = import.meta.glob(["./**/*.test.ts", "./**/*.test.tsx", "!./acTags.12.test.ts"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;

describe("12 AC27 — every behavioral criterion has a committed, tagged test", () => {
  // AC25 is the CI gate + the diff-path check (Task 9 Step 6), AC26 the owner's phone check in the PR description.
  it("AC1–AC24 each appear in a describe title that names Spec 12", () => {
    const tagged = taggedCriteria("12", describeTitles(Object.values(tests)), "anchored");
    const missing = Array.from({ length: 24 }, (_, i) => i + 1).filter((n) => !tagged.has(n));
    expect(missing).toEqual([]);
  });
});
