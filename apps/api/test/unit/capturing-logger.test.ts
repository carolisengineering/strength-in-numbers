// apps/api/test/unit/capturing-logger.test.ts
import { readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { capturingLogger } from "../helpers/capturing-logger.js";
import { API_ROOT, parseTs, placeOf, rel, tsFilesUnder } from "./helpers/ts-program.js";

/**
 * The `pino` calls that may build a capture logger by hand: any but `pino({ … })`, one object literal, which can't be
 * given somewhere to write (minor 1207). `capturing-logger.ts`, the shared helper, is the one file that may. Limit: the
 * call is found by the name `pino`, so an import renamed to something else isn't seen.
 */
function inlineCaptures(sf: ts.SourceFile): string[] {
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "pino") {
      const [options, ...rest] = node.arguments;
      if (options === undefined || !ts.isObjectLiteralExpression(options) || rest.length > 0) found.push(placeOf(sf, node));
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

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

  it.each([
    'pino({ level: "debug" }, { write })',
    'pino({ level: "debug", base: null }, { write })',
    "pino({ level }, stream)",
    "pino({}, pino.destination(1))",
    "pino(stream)",
  ])("minor 1207: %s is flagged", (call) => {
    expect(inlineCaptures(parseTs(`${API_ROOT}test/unit/fixture.ts`, `\nconst log = ${call};\n`))).toEqual([`test/unit/fixture.ts:2 ${call}`]);
  });

  it.each(['pino({ level: "silent" })', "createLogger(config, { write })"])("minor 1207: %s is not flagged", (call) => {
    expect(inlineCaptures(parseTs(`${API_ROOT}test/unit/fixture.ts`, `const log = ${call};\n`))).toEqual([]);
  });

  it("minor 927: no test file builds a capture logger inline", () => {
    const files = tsFilesUnder("test").filter((f) => rel(f) !== "test/helpers/capturing-logger.ts");
    expect(files.flatMap((f) => inlineCaptures(parseTs(f, readFileSync(f, "utf8"))))).toEqual([]);
  });
});
