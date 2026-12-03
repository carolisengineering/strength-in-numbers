import { describe, expect, it } from "vitest";

import { describeTitles, taggedCriteria } from "./acTags";

// Spec 99.9 is one no spec uses, so these samples can't tag a real criterion when the acTags scans read this file.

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
    ].join("\n");
    expect(describeTitles([source])).toEqual([
      "99.9 AC1 — the \"set\" and `rep`",
      "99.9 AC2 — it doesn\\'t stop here",
      '99.9 AC3 — a \\"quoted\\" word',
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

describe("taggedCriteria — mentions and anchored", () => {
  it("mentions counts every ACn in a title that names the spec anywhere", () => {
    expect(taggedCriteria("99.9", ["Spec 99.9 plan rows: AC4 / AC5 (10.2 AC7)", "10.2 AC8"], "mentions")).toEqual(new Set([4, 5, 7]));
  });

  it("anchored counts every ACn in a title that starts with '<spec> AC'", () => {
    expect(taggedCriteria("99.9", ["99.9 AC3 and AC4 (10.2 AC7)", "see 99.9 AC9"], "anchored")).toEqual(new Set([3, 4, 7]));
  });
});

describe("taggedCriteria — the spec number is matched literally and whole", () => {
  it.each(["strict", "strictNumbers", "mentions", "anchored"] as const)("%s: 10.2 does not match 1022, and 10.1 does not match 10.10", (mode) => {
    expect(taggedCriteria("10.2", ["1022 AC3"], mode as "strictNumbers").size).toBe(0);
    expect(taggedCriteria("10.1", ["10.10 AC3"], mode as "strictNumbers").size).toBe(0);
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
    // acTags.06-5
    mentions: () => {
      const tagged = new Set<number>();
      for (const title of source.matchAll(/describe\(\s*(["'`])((?:(?!\1)[\s\S])*99\.9(?:(?!\1)[\s\S])*)\1/g)) {
        for (const ac of title[2]!.matchAll(/AC(\d+)/g)) tagged.add(Number(ac[1]));
      }
      return tagged;
    },
    // acTags.12
    anchored: () => {
      const tagged = new Set<number>();
      for (const title of source.matchAll(/describe\(\s*(["'`])(99\.9 AC(?:(?!\1)[\s\S])*)\1/g)) {
        for (const ac of title[2]!.matchAll(/AC(\d+)/g)) tagged.add(Number(ac[1]));
      }
      return tagged;
    },
  };

  it.each(["strict", "strictNumbers", "mentions", "anchored"] as const)("%s", (mode) => {
    const expected = legacy[mode]();
    expect(expected.size).toBeGreaterThan(0);
    expect(taggedCriteria("99.9", describeTitles([source]), mode as "strictNumbers")).toEqual(expected);
  });
});
