import { describe, expect, it } from "vitest";

// Raw source of every non-test module under src.
const sources = import.meta.glob(["../**/*.ts", "../**/*.tsx", "!../**/*.test.ts", "!../**/*.test.tsx", "!../test/**"], {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

// A CSS selector string such as input[type="radio"] is a query, not a radio: the lookahead skips `"]`. `\{?` reads
// `type={"radio"}` (minor 549).
const NATIVE_RADIO = /type[:=]\s*\{?["']radio["'](?!\])/;

describe("17.13 AC16 — radios have two looks", () => {
  it("found the sources", () => {
    expect(Object.keys(sources).length).toBeGreaterThan(200);
  });

  it("a native radio is rendered only by RadioChip and Segmented", () => {
    const owners = Object.entries(sources)
      .filter(([, source]) => NATIVE_RADIO.test(source))
      .map(([path]) => path)
      .sort();
    expect(owners).toEqual(["./RadioChip.tsx", "./Segmented.tsx"]);
  });

  it("minor 549: the pattern reads every spelling of a radio's type, and skips a CSS selector", () => {
    for (const s of ['type="radio"', "type='radio'", 'type={"radio"}', 'type: "radio"']) expect(NATIVE_RADIO.test(s), s).toBe(true);
    expect(NATIVE_RADIO.test('input[type="radio"]')).toBe(false);
  });
});
