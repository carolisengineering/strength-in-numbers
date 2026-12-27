import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { describeTitles, taggedCriteria } from "../helpers/acTags.js";

const TEST = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Spec 13.2: AC4–AC18 (Phase A) and AC29 (Phase B, the dashboard) are the API's; each appears in a describe title as "13.2 ACn". */
describe("13.2 — AC4–AC18 and AC29 each have a tagged API test", () => {
  it("each API criterion is tagged", () => {
    const sources = readdirSync(join(TEST, "unit"), { recursive: true, encoding: "utf8" })
      .filter((n) => n.endsWith(".test.ts"))
      .map((f) => readFileSync(join(TEST, "unit", f), "utf8"));
    const tagged = taggedCriteria("13.2", describeTitles(sources));
    const wanted = [...Array.from({ length: 15 }, (_, i) => i + 4), 29];
    expect(wanted.filter((n) => !tagged.has(n))).toEqual([]);
  });
});
