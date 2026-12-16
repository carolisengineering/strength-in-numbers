import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { describeTitles, taggedCriteria } from "./acTags.js";

const DIR = dirname(fileURLToPath(import.meta.url));

/** The criteria of `spec` named in the describe titles of `sources`, read as the web's scans read them. */
const tagsIn = (sources: readonly string[], spec: string): Set<number> => taggedCriteria(spec, describeTitles(sources));

/** Refactor 2 PR 8a: spec 99.9 so the samples tag nothing a gate wants (this file is scanned too). */
const SAMPLE = [
  'describe("99.9 AC1 — a \\"quoted\\" word", () => {});',
  "describe('99.9 AC2 — it\\'s escaped', () => {});",
  'describe("99.9 AC3 — it doesn\'t end early", () => {});',
  'describe.skipIf(!shouldRunIntegration())("99.9 AC7 — skipped without a database", () => {});',
  'describe("99.9 AC20, AC21 and AC22 — a group", () => {});',
].join("\n");

/** Spec 10.4 AC41 (core part): AC1–AC18 and the 2026-10-24 amendment's AC42–AC54 each appear in a describe title as "10.4 ACn". */
describe("10.4 AC41 — AC1–AC18 and AC42–AC54 each have a tagged core test", () => {
  it("each Phase A criterion is tagged", () => {
    const sources = readdirSync(DIR)
      .filter((n) => n.endsWith(".test.ts"))
      .map((f) => readFileSync(join(DIR, f), "utf8"));
    const tagged = tagsIn(sources, "10.4");
    const wanted = [...Array.from({ length: 18 }, (_, i) => i + 1), ...Array.from({ length: 13 }, (_, i) => i + 42)];
    expect(wanted.filter((n) => !tagged.has(n))).toEqual([]);
  });
});

describe("refactor 2 PR 8a — the check reads titles as the web's scans do", () => {
  it("an escaped quote of its own kind, another quote mark, a skipIf prefix and a grouped title", () => {
    expect([...tagsIn([SAMPLE], "99.9")].sort((a, b) => a - b)).toEqual([1, 2, 3, 7, 20, 21, 22]);
  });
});
