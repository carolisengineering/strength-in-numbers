import { describe, expect, it } from "vitest";

import { describeTitles, taggedCriteria } from "./test/acTags";

const tests = import.meta.glob(["./**/*.test.ts", "./**/*.test.tsx", "!./acTags.20-1.test.ts"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;

describe("20.1 AC30 — every criterion has a committed, tagged test", () => {
  // AC1–AC28, AC29 (step focus and structure; the harness covers the rest), AC30, AC32.
  // AC31 is the staging rehearsal (gym checklist).
  it("each wanted criterion appears in a describe title that names Spec 20.1", () => {
    const tagged = taggedCriteria("20.1", describeTitles(Object.values(tests)), "anchored");
    const wanted = [...Array.from({ length: 28 }, (_, i) => i + 1), 29, 30, 32];
    expect(wanted.filter((n) => !tagged.has(n))).toEqual([]);
  });
});
