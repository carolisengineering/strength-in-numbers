import { describe, expect, it } from "vitest";

// Raw source of every non-test module under src, outside src/test/ (the pattern in workouts/hygiene.test.ts).
const sources = import.meta.glob(
  ["../**/*.ts", "../**/*.tsx", "!../**/*.test.ts", "!../**/*.test.tsx", "!../test/**"],
  { query: "?raw", import: "default", eager: true },
) as Record<string, string>;

const offenders = (pattern: RegExp) =>
  Object.entries(sources)
    .filter(([, source]) => pattern.test(source))
    .map(([path]) => path)
    .sort();

/**
 * A date built outside ui/dateText.ts (minor 529): any `Intl.DateTimeFormat(` but a zone-only
 * `Intl.DateTimeFormat().resolvedOptions(`, `toLocaleDateString` / `toLocaleTimeString`, any `toLocaleString(`, and a
 * hand-written month table. Minor 752: a pinned `("en-US")` is no exemption by itself, since a date can pin it too.
 * Minor 780: the Hevy screens' counts go through one helper, the only exemption, which holds that one call.
 */
const DATE_BUILDERS = /Intl\.DateTimeFormat\((?!\)\.resolvedOptions\()|toLocale(?:Date|Time)String|toLocaleString\(|["']Jan["']\s*,\s*["']Feb["']/;
/** The Hevy screens' count helper: `n.toLocaleString("en-US")` and nothing else (checked below). */
const HEVY_COUNT_FILE = "../features/hevy/formatHevyCount.ts";

/**
 * What in the Hevy count helper's text the scan would flag: every date builder left once its one count call is taken
 * out, so the helper is exempt for that call only (minor 786), and "no count call" when the call is missing.
 */
function strayInHevyCount(source: string): string[] {
  const stray = [...source.replace('n.toLocaleString("en-US")', "").matchAll(new RegExp(DATE_BUILDERS, "g"))].map((m) => m[0]);
  if (!source.includes('n.toLocaleString("en-US")')) stray.push("no count call");
  return stray;
}

describe("17.13 AC1 — one module", () => {
  it("found the sources it is meant to scan", () => {
    expect(Object.keys(sources).length).toBeGreaterThan(200);
    expect(sources["./dateText.ts"]).toBeDefined();
    expect(Object.keys(sources).some((path) => path.startsWith("../test/"))).toBe(false);
  });

  it("no module names the British locale", () => {
    expect(offenders(/en-GB/)).toEqual([]);
  });

  it("the date module never forces an hour cycle", () => {
    expect(sources["./dateText.ts"]).not.toMatch(/hourCycle|hour12/);
  });

  it("dates are built only in ui/dateText.ts and the Hevy import's month-year helper (and the Hevy count helper)", () => {
    expect(offenders(DATE_BUILDERS)).toEqual([HEVY_COUNT_FILE, "../features/hevy/import/RunStep.tsx", "./dateText.ts"].sort());
  });

  it("minor 780: the count helper holds one toLocaleString, and it is the count", () => {
    const source = sources[HEVY_COUNT_FILE];
    expect(source).toBeDefined();
    expect(strayInHevyCount(source!)).toEqual([]);
  });

  it("minor 529: the pattern catches an empty-argument format, toLocaleString and a hand-written month table", () => {
    for (const sample of ["new Intl.DateTimeFormat().format(d)", "d.toLocaleString()", 'const M = ["Jan", "Feb"]']) {
      expect(sample, sample).toMatch(DATE_BUILDERS);
    }
  });

  it("minor 752: a date that pins en-US is a date builder", () => {
    expect('new Date(x).toLocaleString("en-US", { month: "short" })').toMatch(DATE_BUILDERS);
  });
});

describe("minor 786 — the count helper holds the count and nothing else", () => {
  it("minor 786: a date builder beside the count is found", () => {
    const sample =
      'export function formatHevyCount(n: number): string {\n  return n.toLocaleString("en-US");\n}\nexport const day = (d: Date) => new Intl.DateTimeFormat("en-US").format(d);\n';
    expect(strayInHevyCount(sample)).toEqual(["Intl.DateTimeFormat("]);
  });

  it("minor 786: a second count call is found", () => {
    const source = sources[HEVY_COUNT_FILE]!;
    const line = '  return n.toLocaleString("en-US");\n';
    expect(strayInHevyCount(source.replace(line, line + line))).toHaveLength(1);
  });

  it("minor 786: the Hevy helper has its own name, so an import by name can't pick the workouts one", () => {
    expect(sources["../features/hevy/formatHevyCount.ts"]).toBeDefined();
    expect(sources["../features/hevy/formatCount.ts"]).toBeUndefined();
    const exporters = Object.entries(sources)
      .filter(([, source]) => /export (?:function|const) formatCount\b/.test(source))
      .map(([path]) => path);
    expect(exporters).toEqual(["../features/workouts/format.ts"]);
  });
});
