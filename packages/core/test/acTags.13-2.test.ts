import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { describeTitles, taggedCriteria } from "./acTags.js";

const DIR = dirname(fileURLToPath(import.meta.url));

/** Spec 13.2: AC1–AC3 (the table and the schema) each appear in a core describe title as "13.2 ACn". The API checks AC4–AC18. */
describe("13.2 — AC1–AC3 each have a tagged core test", () => {
  it("each core criterion is tagged", () => {
    const sources = readdirSync(DIR)
      .filter((n) => n.endsWith(".test.ts"))
      .map((f) => readFileSync(join(DIR, f), "utf8"));
    const tagged = taggedCriteria("13.2", describeTitles(sources));
    expect([1, 2, 3].filter((n) => !tagged.has(n))).toEqual([]);
  });
});
