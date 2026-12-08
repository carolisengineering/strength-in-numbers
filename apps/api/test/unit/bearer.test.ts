// apps/api/test/unit/bearer.test.ts
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { rel, tsFilesUnder } from "./helpers/ts-program.js";

/** The fake bearer token, and `BEARER_JSON` rebuilt by spreading `BEARER` (with no third key). */
const TOKEN = /"Bearer test-token"/;
const REBUILT_JSON = /\{\s*\.\.\.BEARER,\s*"content-type":\s*"application\/json",?\s*\}/;

describe("minor 928 — one bearer header", () => {
  it("minor 928 (final review): no test writes out BEARER or BEARER_JSON again", () => {
    const self = fileURLToPath(import.meta.url);
    const flagged = [...tsFilesUnder("test/unit"), ...tsFilesUnder("test/integration")]
      .filter((file) => file !== self)
      .filter((file) => {
        const text = readFileSync(file, "utf8");
        return TOKEN.test(text) || REBUILT_JSON.test(text);
      })
      .map(rel);
    expect(flagged).toEqual([]);
  });
});
