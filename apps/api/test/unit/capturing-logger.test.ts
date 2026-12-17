// apps/api/test/unit/capturing-logger.test.ts
import { readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { capturingLogger } from "../helpers/capturing-logger.js";
import { API_ROOT, parseTs, placeOf, rel, tsFilesUnder } from "./helpers/ts-program.js";

/** `pino`, `lib.pino` or `pino.default`. */
const isPino = (callee: ts.Expression): boolean =>
  ts.isPropertyAccessExpression(callee) ? callee.name.text === "pino" || (callee.name.text === "default" && isPino(callee.expression)) : ts.isIdentifier(callee) && callee.text === "pino";

/**
 * The `pino` calls that may build a capture logger by hand: any but `pino({ … })`, one object literal, so none is handed
 * a stream (minor 1207). `capturing-logger.ts`, the shared helper, is the one file that may. Limits: the call is found by
 * the name `pino`, so an import renamed to something else isn't seen; nor is a capture set up inside the one object (a
 * `write` method, `hooks`, `transport`), or through Fastify's own `logger` option.
 */
function inlineCaptures(sf: ts.SourceFile): string[] {
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && isPino(node.expression)) {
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
    'lib.pino({ level: "debug" }, { write })',
    'pino.default({ level: "debug" }, { write })',
  ])("minor 1207: %s is flagged", (call) => {
    expect(inlineCaptures(parseTs(`${API_ROOT}test/unit/fixture.ts`, `\nconst log = ${call};\n`))).toEqual([`test/unit/fixture.ts:2 ${call}`]);
  });

  it.each(['pino({ level: "silent" })', "createLogger(config, { write })"])("minor 1207: %s is not flagged", (call) => {
    expect(inlineCaptures(parseTs(`${API_ROOT}test/unit/fixture.ts`, `const log = ${call};\n`))).toEqual([]);
  });

  it("minor 927: no test file builds a capture logger inline; the scan finds the shared helper's own", () => {
    const flagged = tsFilesUnder("test").filter((f) => inlineCaptures(parseTs(f, readFileSync(f, "utf8"))).length > 0);
    expect(flagged.map(rel)).toEqual(["test/helpers/capturing-logger.ts"]);
  });
});
