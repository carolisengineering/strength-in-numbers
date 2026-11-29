import { describe, expect, it } from "vitest";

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
    const tagged = new Set<string>();
    for (const source of Object.values(tests)) {
      for (const title of source.matchAll(/describe\(\s*(["'`])((?:(?!\1)[\s\S])*)\1/g)) {
        for (const group of title[2]!.matchAll(/17\.14 ((?:AC\d+[a-z]?(?:\s*(?:,|\/|and)\s*)?)+)/g)) {
          for (const ac of group[1]!.matchAll(/AC(\d+[a-z]?)/g)) tagged.add(ac[1]!);
        }
      }
    }
    expect(WANTED.filter((n) => !tagged.has(n))).toEqual([]);
  });
});
