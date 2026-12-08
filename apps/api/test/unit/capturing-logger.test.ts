// apps/api/test/unit/capturing-logger.test.ts
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { capturingLogger } from "../helpers/capturing-logger.js";
import { API_ROOT, rel } from "./helpers/ts-program.js";

/** Every `.ts` file under `dir`, recursively. */
function tsFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return tsFiles(path);
    return e.name.endsWith(".ts") ? [path] : [];
  });
}

/** An inline capture logger: a pino logger at a named level writing to a function of the test's own. */
const INLINE_CAPTURE = /pino\(\s*\{\s*level:\s*"\w+"\s*\}\s*,\s*\{\s*write/;

describe("minor 927 — one capture logger", () => {
  it("minor 927: the level option drops lines below it, and raw keeps the text", () => {
    const { logger, lines, raw } = capturingLogger({ level: "info" });
    logger.debug("d");
    logger.info({ k: 1 }, "i");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ msg: "i", k: 1 });
    expect(raw).toHaveLength(1);
    expect(JSON.parse(raw[0]!)).toEqual(lines[0]);
  });

  it("minor 927: no test file builds a capture logger inline", () => {
    const files = [...tsFiles(join(API_ROOT, "test/unit")), ...tsFiles(join(API_ROOT, "test/integration"))];
    const inline = files.filter((f) => INLINE_CAPTURE.test(readFileSync(f, "utf8"))).map(rel);
    expect(inline).toEqual([]);
  });
});
