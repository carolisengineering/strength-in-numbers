import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { describeTitles, taggedCriteria } from "../helpers/acTags.js";

const TEST = join(dirname(fileURLToPath(import.meta.url)), "..");
/** AC33 is the `bench:hevy-import` dev tool and AC36 is CI itself; neither is a test. */
const UNTESTED = new Set([33, 36]);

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

/** Spec 19.1 Phase B: every behavioral criterion appears in a describe title as "19.1 ACn". */
describe("19.1 AC36 — AC15–AC35 each have a tagged API test", () => {
  it("each Phase B criterion is tagged", () => {
    const sources = ["unit", "integration"].flatMap((dir) =>
      readdirSync(join(TEST, dir))
        .filter((n) => n.endsWith(".test.ts"))
        .map((f) => readFileSync(join(TEST, dir, f), "utf8")),
    );
    const tagged = tagsIn(sources, "19.1");
    const wanted = Array.from({ length: 21 }, (_, i) => i + 15).filter((n) => !UNTESTED.has(n));
    expect(wanted.filter((n) => !tagged.has(n))).toEqual([]);
  });
});

describe("refactor 2 PR 8a — the check reads titles as the web's scans do", () => {
  it("an escaped quote of its own kind, another quote mark, a skipIf prefix and a grouped title", () => {
    expect([...tagsIn([SAMPLE], "99.9")].sort((a, b) => a - b)).toEqual([1, 2, 3, 7, 20, 21, 22]);
  });
});
