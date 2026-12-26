import { describe, expect, it } from "vitest";

import { describeTitles, taggedCriteria } from "./test/acTags";

const tests = import.meta.glob(["./**/*.test.ts", "./**/*.test.tsx", "!./acTags.06-6.test.ts"], {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

describe("06.6 AC28 — every behavioral criterion has a tagged test", () => {
  // AC28 is this file, AC29 the seams scan (`storage/tabs.scan.test.ts`), AC30 the docs, AC31 the owner's check on
  // real browsers (the gym checklist).
  it("AC1–AC27 each appear in a describe title as '06.6 ACn'", () => {
    const tagged = taggedCriteria("06.6", describeTitles(Object.values(tests)), "strict");
    const wanted = Array.from({ length: 27 }, (_, i) => String(i + 1));
    expect(wanted.filter((n) => !tagged.has(n))).toEqual([]);
  });
});
