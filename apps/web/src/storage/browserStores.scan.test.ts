import { readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { filesUnder, stripTsComments } from "../test/sourceScan";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..");
const rel = (path: string) => relative(SRC, path).split("\\").join("/");

/** IndexedDB, the Cache API and Web SQL: browser stores that a `Storage.prototype.setItem` spy can't see. */
const OTHER_STORE = /\bindexedDB\b|\bIDBFactory\b|\bcaches\s*\.|\bCacheStorage\b|\bopenDatabase\b/;

describe("10.9 AC9, minor 1308 — Storage is the only browser store the app writes", () => {
  it("minor 1308: no source names IndexedDB, the Cache API or Web SQL, so a setItem spy sees every write", () => {
    const offenders = filesUnder(SRC, /\.tsx?$/)
      .filter((path) => !/\.test\.tsx?$/.test(path))
      .filter((path) => OTHER_STORE.test(stripTsComments(readFileSync(path, "utf8"))))
      .map(rel);
    expect(offenders).toEqual([]);
  });
});
