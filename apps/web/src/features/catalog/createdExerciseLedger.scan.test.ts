import { readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { filesUnder, stripTsComments } from "../../test/sourceScan";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "../..");
const rel = (path: string) => relative(SRC, path).split("\\").join("/");
const sources = filesUnder(SRC, /\.tsx?$/)
  .filter((path) => !/\.test\.tsx?$/.test(path))
  .map((path) => ({ path: rel(path), text: stripTsComments(readFileSync(path, "utf8")) }));

describe("minor 1302 — a screen builds its ledger once, not on every render", () => {
  it("minor 1302: every ledger a screen holds is built by a useState initializer, never inside useRef(new …)", () => {
    const holders = sources.filter((s) => /\bnew CreatedExerciseLedger\(/.test(s.text)).map((s) => s.path);
    expect(holders).toEqual(["features/hevy/import/useImportSession.ts", "features/routines/import/ImportSession.tsx"]);
    for (const { path, text } of sources.filter((s) => holders.includes(s.path))) {
      expect([path, /useRef\(\s*new CreatedExerciseLedger\(/.test(text)]).toEqual([path, false]);
      expect([path, /useState\(\(\) => new CreatedExerciseLedger\(\)\)/.test(text)]).toEqual([path, true]);
    }
  });
});
