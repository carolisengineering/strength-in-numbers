import { describe, expect, it } from "vitest";

import { describeTitles, taggedCriteria } from "./acTags";
import { readSource } from "./sourceScan";

// Spec 99.9 is one no spec uses, so these samples can't tag a real criterion when the acTags scans read this file.
// These samples, and every describe title in this file, name spec 99.9 only. Other specs' numbers below (10.2 AC7,
// 17.1 AC12, 06.2 AC14, 10.1 / 10.10, 1022, 17.12 / 12) sit in plain strings handed to `taggedCriteria`, which the
// acTags scans never read as titles (minor 951).

describe("describeTitles", () => {
  it("minor 419: a title with an apostrophe is read", () => {
    expect(describeTitles(['describe("99.9 AC5 — it doesn\'t x", () => {})'])).toEqual(["99.9 AC5 — it doesn't x"]);
  });

  it("minor 759: a backtick title over two lines is read", () => {
    expect(describeTitles(["describe(`99.9 AC5 — a\n  b`, () => {})"])).toEqual(["99.9 AC5 — a\n  b"]);
  });

  it("reads a title holding the other quote kinds, and one with an escaped quote of its own kind, whole", () => {
    const source = [
      "describe('99.9 AC1 — the \"set\" and `rep`', () => {});",
      "describe('99.9 AC2 — it doesn\\'t stop here', () => {});",
      'describe("99.9 AC3 — a \\"quoted\\" word", () => {});',
      "describe(`99.9 AC4 — a \\` b`, () => {});",
    ].join("\n");
    expect(describeTitles([source])).toEqual([
      "99.9 AC1 — the \"set\" and `rep`",
      "99.9 AC2 — it doesn\\'t stop here",
      '99.9 AC3 — a \\"quoted\\" word',
      "99.9 AC4 — a \\` b", // minor 954
    ]);
  });

  it("gives up at once on a title that never closes, however many backslashes follow", () => {
    // Spelled in two pieces so the scans that read this file don't see an opener here.
    const unclosed = "describe" + '("x ' + "a\\b".repeat(26);
    const started = performance.now();
    expect(describeTitles([unclosed])).toEqual([]);
    expect(performance.now() - started).toBeLessThan(250);
  });

  it("reads every source in order, with space before the title", () => {
    expect(describeTitles(['describe(\n  "a", () => {}); describe("b", () => {});', "describe( 'c', () => {})"])).toEqual(["a", "b", "c"]);
  });
});

describe("taggedCriteria — strict", () => {
  it("reads only the criteria in the spec's own group, letters kept", () => {
    expect(taggedCriteria("99.9", ["99.9 AC3, AC4 and AC5 — x"], "strict")).toEqual(new Set(["3", "4", "5"]));
    expect(taggedCriteria("99.9", ["99.9 AC3; see 10.2 AC7"], "strict")).toEqual(new Set(["3"]));
    expect(taggedCriteria("99.9", ["99.9 AC3a / AC12 — x"], "strict")).toEqual(new Set(["3a", "12"]));
  });

  it("strictNumbers gives numbers and, like the numeric scans, ends a group at a letter", () => {
    expect(taggedCriteria("99.9", ["99.9 AC3, AC4 and AC5 — x"], "strictNumbers")).toEqual(new Set([3, 4, 5]));
    expect(taggedCriteria("99.9", ["99.9 AC3a, AC4"], "strictNumbers")).toEqual(new Set([3]));
    expect(taggedCriteria("99.9", ["99.9 AC34 (06.2 AC14)"], "strictNumbers")).toEqual(new Set([34]));
  });
});

describe("minor 951 — this file's titles name spec 99.9 only", () => {
  it("minor 951: every describe( text here names 99.9 or no spec", () => {
    const groups = describeTitles([readSource(import.meta.url, "./acTags.test.ts")]).flatMap((title) =>
      [...title.matchAll(/(?<![\d.])(\d+(?:\.\d+)?) AC\d/g)].map((m) => m[1]!),
    );
    expect(groups.length).toBeGreaterThan(0);
    expect(groups.filter((g) => g !== "99.9")).toEqual([]);
  });
});

describe("taggedCriteria — the spec number is matched literally and whole", () => {
  it.each(["strict", "strictNumbers"] as const)("%s: 10.2 does not match 1022, and 10.1 does not match 10.10", (mode) => {
    expect(taggedCriteria("10.2", ["1022 AC3"], mode).size).toBe(0);
    expect(taggedCriteria("10.1", ["10.10 AC3"], mode).size).toBe(0);
  });

  it("minor 825: strict never reads a spec from the end of another's number", () => {
    for (const mode of ["strict", "strictNumbers"] as const) expect(taggedCriteria("12", ["17.12 AC3, AC4"], mode).size).toBe(0);
    expect(taggedCriteria("12", ["12 AC3 (17.12 AC4)", "Spec 12 AC5"], "strict")).toEqual(new Set(["3", "5"]));
  });

  it("Review Focus 4: a range tags its first criterion only", () => {
    expect(taggedCriteria("99.9", ["99.9 AC6–AC12 — x"], "strict")).toEqual(new Set(["6"]));
  });
});

describe("taggedCriteria matches each generation's regex on a table of titles", () => {
  const TITLES = [
    "99.9 AC1 — a",
    "99.9 AC2, AC3 and AC4 — b",
    "99.9 AC5 / AC6; 10.2 AC7",
    "99.9 AC8a, AC9 — c",
    "Spec 99.9 AC10 (AC11)",
    "17.1 AC12 (99.9 AC13)",
    "no spec AC14",
    "99.9 — d AC15",
  ];
  const source = TITLES.map((t) => `describe("${t}", () => {});`).join("\n");
  const legacy = {
    // acTags.17-14
    strict: () => {
      const tagged = new Set<string>();
      for (const title of source.matchAll(/describe\(\s*(["'`])((?:(?!\1)[\s\S])*)\1/g)) {
        for (const group of title[2]!.matchAll(/99\.9 ((?:AC\d+[a-z]?(?:\s*(?:,|\/|and)\s*)?)+)/g)) {
          for (const ac of group[1]!.matchAll(/AC(\d+[a-z]?)/g)) tagged.add(ac[1]!);
        }
      }
      return tagged;
    },
    // acTags.17-1
    strictNumbers: () => {
      const tagged = new Set<number>();
      for (const title of source.matchAll(/describe\(\s*(["'`])((?:(?!\1)[\s\S])*)\1/g)) {
        for (const group of title[2]!.matchAll(/99\.9 ((?:AC\d+(?:\s*(?:,|\/|and)\s*)?)+)/g)) {
          for (const ac of group[1]!.matchAll(/AC(\d+)/g)) tagged.add(Number(ac[1]));
        }
      }
      return tagged;
    },
  };

  it.each(["strict", "strictNumbers"] as const)("%s", (mode) => {
    const expected = legacy[mode]();
    expect(expected.size).toBeGreaterThan(0);
    expect(taggedCriteria("99.9", describeTitles([source]), mode)).toEqual(expected);
  });
});
