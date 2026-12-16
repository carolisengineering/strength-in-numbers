import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import * as core from "../src/index.js";
import { describeTitles, taggedCriteria } from "./acTags.js";

const DIR = dirname(fileURLToPath(import.meta.url));
const SRC = join(DIR, "../src");

/** The Phase A modules (Spec 19.1 §3.2). */
const IMPORT_MODULES = [
  "dto/hevy-import.ts",
  "hevy/importText.ts",
  "hevy/importShared.ts",
  "hevy/importWorkout.ts",
  "hevy/duplicate.ts",
  "hevy/importRoutine.ts",
  "hevy/importTemplate.ts",
];

describe("19.1 AC13 — the import schemas are exported, so the static-message probe reaches them", () => {
  it("each new schema is an exported Zod schema, so static-issue-messages.test.ts probes it", () => {
    const names = [
      "HevyImportSetSchema",
      "HevyImportExerciseSchema",
      "HevyImportWorkoutSchema",
      "HevyImportBatchSchema",
      "HevyImportResultSchema",
      "HevyImportResponseSchema",
      "HevyImportFinishResponseSchema",
    ];
    for (const name of names) expect("_zod" in ((core as Record<string, unknown>)[name] as object), name).toBe(true);
  });
});

describe("19.1 AC14 — no clock, Intl, randomness or DOM in the import modules", () => {
  it.each(IMPORT_MODULES)("%s", (file) => {
    const source = readFileSync(join(SRC, file), "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
    for (const banned of [/\bDate\.now\b/, /new Date\(\s*\)/, /\bIntl\b/, /\bMath\.random\b/, /\bwindow\b/, /\bdocument\b/, /\bperformance\b/]) {
      expect(source, String(banned)).not.toMatch(banned);
    }
  });
});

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

/** Spec 19.1 Phase A: AC1–AC14 each appear in a describe title as "19.1 ACn". */
describe("19.1 AC14 — AC1–AC14 each have a tagged core test", () => {
  it("each Phase A criterion is tagged", () => {
    const sources = readdirSync(DIR)
      .filter((n) => n.endsWith(".test.ts"))
      .map((f) => readFileSync(join(DIR, f), "utf8"));
    const tagged = tagsIn(sources, "19.1");
    const wanted = Array.from({ length: 14 }, (_, i) => i + 1);
    expect(wanted.filter((n) => !tagged.has(n))).toEqual([]);
  });

  it("minor 758: a title with an apostrophe is read", () => {
    // AC99, a number the gate doesn't want: this file is scanned too, so a wanted number here would tag itself.
    expect([...tagsIn(['describe("19.1 AC99 — it doesn\'t", () => {})'], "19.1")]).toEqual([99]);
  });
});

describe("refactor 2 PR 8a — the check reads titles as the web's scans do", () => {
  it("an escaped quote of its own kind, another quote mark, a skipIf prefix and a grouped title", () => {
    expect([...tagsIn([SAMPLE], "99.9")].sort((a, b) => a - b)).toEqual([1, 2, 3, 7, 20, 21, 22]);
  });
});
