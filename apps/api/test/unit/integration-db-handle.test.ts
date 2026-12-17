// apps/api/test/unit/integration-db-handle.test.ts
import { readFileSync } from "node:fs";
import type { PrismaClient } from "@prisma/client";
import ts from "typescript";
import { afterAll, describe, expect, it, vi } from "vitest";
import { API_ROOT, parseTs, placeOf, tsFilesUnder } from "./helpers/ts-program.js";
import { IntegrationDbHandle, useIntegrationDb } from "../integration/db-lifecycle.js";
import type { AppIntegrationDb } from "../integration/helpers.js";

/** A stand-in for a started database: each field is a distinct marker, and `stop` counts its calls. */
function fakeDb(): AppIntegrationDb & { stops: number } {
  const db = {
    prisma: { marker: "prisma" } as unknown as PrismaClient,
    app: { marker: "app" } as unknown as PrismaClient,
    url: "postgres://owner@host/db",
    appUrl: "postgres://sin_app@host/db",
    container: undefined,
    stops: 0,
    stop: async () => {
      db.stops += 1;
    },
  };
  return db;
}

const GETTERS = ["prisma", "app", "url", "appUrl", "container"] as const;

describe("refactor 10b — the integration database handle", () => {
  it.each(GETTERS)("reading %s before beforeAll throws a clear message", (key) => {
    const handle = new IntegrationDbHandle();
    expect(() => handle[key]).toThrow("integration database used before beforeAll");
  });

  it.each(GETTERS)("after attach, %s is the started database's", (key) => {
    const handle = new IntegrationDbHandle();
    const db = fakeDb();
    handle.attach(db);
    expect(handle[key]).toBe(db[key]);
  });

  it("stop before attach resolves and does nothing", async () => {
    await expect(new IntegrationDbHandle().stop()).resolves.toBeUndefined();
  });

  it("stop after attach stops the started database once", async () => {
    const handle = new IntegrationDbHandle();
    const db = fakeDb();
    handle.attach(db);
    await handle.stop();
    expect(db.stops).toBe(1);
  });
});

// Review Focus 1: a skipped file still runs its hooks. Without RUN_INTEGRATION the helper's beforeAll starts nothing,
// and its afterEach truncate and afterAll stop must not touch the database it never started (either would throw here).
vi.stubEnv("RUN_INTEGRATION", "");
afterAll(() => {
  vi.unstubAllEnvs();
});

describe("refactor 10b — useIntegrationDb without RUN_INTEGRATION", () => {
  const db = useIntegrationDb({ truncate: "TRUNCATE nothing" });

  it("starts nothing, so the handle is still unattached", () => {
    expect(db.attached).toBe(false);
    expect(() => db.prisma).toThrow("integration database used before beforeAll");
  });

  it("a second test runs after the first one's truncate hook, which did nothing", () => {
    expect(db.attached).toBe(false);
  });
});

const HANDLE_HOOKS = new Set(["useIntegrationDb", "usePrivateIntegrationDb"]);

/** `node` with the parentheses, `!`, `as` and `satisfies` around it, none of which change its value. */
function wrapped(node: ts.Node): ts.Node {
  let value = node;
  while (ts.isParenthesizedExpression(value.parent) || ts.isNonNullExpression(value.parent) || ts.isAsExpression(value.parent) || ts.isSatisfiesExpression(value.parent)) {
    value = value.parent;
  }
  return value;
}

/** The variables a file sets from one of the two hooks, where declared or later; and the hook calls that set none. */
function handleNames(sf: ts.SourceFile): { names: Set<string>; unnamed: ts.CallExpression[] } {
  const names = new Set<string>();
  const unnamed: ts.CallExpression[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && HANDLE_HOOKS.has(node.expression.text)) {
      const { parent } = wrapped(node);
      const assigned = ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken ? parent.left : undefined;
      const target = ts.isVariableDeclaration(parent) ? parent.name : assigned;
      if (target !== undefined && ts.isIdentifier(target)) names.add(target.text);
      else unnamed.push(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return { names, unnamed };
}

const LOGICAL = new Set([ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken]);
const EQUALITY = new Set([
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
]);
const isNothing = (e: ts.Expression) => e.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(e) && e.text === "undefined");

/** Whether `parent` asks if `value`, one of its children, is there. */
function testsTruth(parent: ts.Node, value: ts.Node): boolean {
  if (ts.isIfStatement(parent) || ts.isWhileStatement(parent) || ts.isDoStatement(parent)) return parent.expression === value;
  if (ts.isForStatement(parent) || ts.isConditionalExpression(parent)) return parent.condition === value;
  if (ts.isPrefixUnaryExpression(parent)) return parent.operator === ts.SyntaxKind.ExclamationToken;
  if (ts.isBinaryExpression(parent)) {
    const operator = parent.operatorToken.kind;
    return LOGICAL.has(operator) || (EQUALITY.has(operator) && isNothing(parent.left === value ? parent.right : parent.left));
  }
  if (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) return parent.expression === value && parent.questionDotToken !== undefined;
  return false;
}

/**
 * Where a file tests a handle for truth (minors 932, 1208). A handle is an object from the first line, so the answer is
 * always yes: a hook guarded by it runs against a database that never started, or never skips. Passing a handle on is
 * fine. A hook call that gives its handle no name is flagged too, since nothing could be checked after it. Names are
 * matched per file, so a second variable of the same name in that file is flagged too. Limits: a test made by a
 * function (`Boolean(db)`), by `typeof`, or through a second name for the handle isn't seen.
 */
function handleTruthTests(sf: ts.SourceFile): string[] {
  const { names, unnamed } = handleNames(sf);
  const found = unnamed.map((call) => placeOf(sf, call));
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && names.has(node.text)) {
      const value = wrapped(node);
      if (testsTruth(value.parent, value)) found.push(placeOf(sf, value.parent));
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

describe("minor 932 — the handle is always truthy", () => {
  const testsIn = (text: string) => handleTruthTests(parseTs(`${API_ROOT}test/integration/fixture.ts`, text));

  const FLAGGED = [
    ["if (db) go();", "if (db) go();"],
    ["if (!db) go();", "!db"],
    ["const no = ! db;", "! db"],
    ["while (db) go();", "while (db) go();"],
    ["do go(); while (db);", "do go(); while (db);"],
    ["for (; db; ) go();", "for (; db; ) go();"],
    ["db && x;", "db && x"],
    ["x && db;", "x && db"],
    ["db || x;", "db || x"],
    ["db ?? x;", "db ?? x"],
    ["const v = db ? x : y;", "db ? x : y"],
    ["const u = db === undefined;", "db === undefined"],
    ["const n = null !== db;", "null !== db"],
    ["const n = db != null;", "db != null"],
    ["db?.prisma;", "db?.prisma"],
    ["if ((db)!) go();", "if ((db)!) go();"],
    ["if (db as unknown) go();", "if (db as unknown) go();"],
  ] as const;

  it.each(FLAGGED)("minor 1208: %s is flagged", (line, source) => {
    expect(testsIn(`const db = useIntegrationDb();\n${line}\n`)).toEqual([`test/integration/fixture.ts:2 ${source}`]);
  });

  it("minor 1208: so is one however the handle is declared", () => {
    const starts = [
      "let db = useIntegrationDb();",
      "const db = usePrivateIntegrationDb({});",
      "let db: IntegrationDbHandle; db = useIntegrationDb();",
      "const db = useIntegrationDb() as unknown as H;",
      "const db = (useIntegrationDb({ truncate }));",
    ];
    for (const start of starts) {
      expect(testsIn(`${start}\nif (!db) go();\n`), start).toEqual(["test/integration/fixture.ts:2 !db"]);
    }
  });

  it("minor 1208 (Review focus 4): using the handle, or passing it on, is not", () => {
    for (const line of ["db.prisma;", "truncate(db);", "function f() {\n  return db;\n}", "const v = x ? db : y;", "if (db.attached) go();", "db.stop?.();"]) {
      expect(testsIn(`const db = useIntegrationDb();\n${line}\n`), line).toEqual([]);
    }
    expect(testsIn("let db: AppIntegrationDb;\nif (!db) go();\n")).toEqual([]);
  });

  it("minor 1208: a hook call whose handle gets no name of its own is flagged, since the scan can't follow it", () => {
    for (const call of ["const { prisma } = useIntegrationDb();", "const all = [useIntegrationDb()];", "this.db = useIntegrationDb();"]) {
      expect(testsIn(`${call}\n`), call).toEqual(["test/integration/fixture.ts:1 useIntegrationDb()"]);
    }
    expect(testsIn("export function useIntegrationDb() {}\n")).toEqual([]);
  });

  it("minor 932: no integration file tests its handle for truthiness", () => {
    const files = tsFilesUnder("test/integration").map((file) => parseTs(file, readFileSync(file, "utf8")));
    const handles = files.reduce((n, sf) => n + handleNames(sf).names.size, 0);
    expect(handles).toBeGreaterThan(0); // a scan that finds no handle checks nothing
    expect(files.flatMap(handleTruthTests)).toEqual([]);
  });
});
