import { readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { onlineManager } from "@tanstack/react-query";
import ts from "typescript";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

import { stubOnline } from "./onlineStub";
import { filesUnder, stripTsComments } from "./sourceScan";
import { parseSource } from "./tsScan";

// Registered before the stub, as a file's own afterEach is: after hooks run as a stack, so this one runs after the
// stub's reset and sees the browser back online.
const seenByOwnAfterEach: boolean[] = [];
afterEach(() => {
  seenByOwnAfterEach.push(navigator.onLine);
});

const online = stubOnline();

describe("stubOnline", () => {
  it("set(false) makes navigator.onLine false, set(true) true again", () => {
    expect(navigator.onLine).toBe(true);
    online.set(false);
    expect(navigator.onLine).toBe(false);
    online.set(true);
    expect(navigator.onLine).toBe(true);
  });

  it("a test that goes offline…", () => {
    online.set(false);
    onlineManager.setOnline(false);
    expect(navigator.onLine).toBe(false);
  });

  it("…leaves the next test online, for the browser and for TanStack", () => {
    expect(navigator.onLine).toBe(true);
    expect(onlineManager.isOnline()).toBe(true);
  });

  it("minor 947: a test that restores every mock…", () => {
    vi.restoreAllMocks();
  });

  it("minor 947: …leaves the stub working in the next test", () => {
    online.set(false);
    expect(navigator.onLine).toBe(false);
  });

  afterAll(() => {
    // The file's own afterEach, registered first, always ran after the stub's reset. A shuffled run can put the
    // other describe's tests first, so the count is a floor (minor 947).
    expect(seenByOwnAfterEach.every((seen) => seen)).toBe(true);
    expect(seenByOwnAfterEach.length).toBeGreaterThanOrEqual(5);
  });
});

/** Code that takes the browser or TanStack offline (minor 1236: a bare `.set(false)` is anything's, so it doesn't count). */
const GOES_OFFLINE = /\bsetOnline\(false\)|\.mockReturnValue\(false\)|Event\(\s*["']offline["']/;

const isCallOf = (node: ts.Node, name: string): node is ts.CallExpression =>
  ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === name;

/**
 * Why a file's `stubOnline()` call is in the wrong place, or `null`, read from the tree (minor 1236): the call comes
 * after the file's first top-level `afterEach` (a statement of the file, however indented), nothing before the call
 * goes offline, and no `beforeAll` goes offline anywhere (the stub's `beforeEach` would undo it before the first test),
 * through `GOES_OFFLINE` or the stub's own handle (`online.set(false)`, final review).
 */
function orderProblem(fileName: string, source: string): string | null {
  const file = parseSource(fileName, source);
  let call: ts.CallExpression | undefined;
  const beforeAlls: ts.CallExpression[] = [];
  const visit = (node: ts.Node): void => {
    if (call === undefined && isCallOf(node, "stubOnline")) call = node;
    if (isCallOf(node, "beforeAll")) beforeAlls.push(node);
    ts.forEachChild(node, visit);
  };
  visit(file);
  if (call === undefined) return null;
  const callAt = call.getStart(file);
  const ownAfter = file.statements.find((statement) => ts.isExpressionStatement(statement) && isCallOf(statement.expression, "afterEach"));
  if (ownAfter !== undefined && ownAfter.getStart(file) > callAt) return "called before the file's first top-level afterEach";
  if (GOES_OFFLINE.test(stripTsComments(source.slice(0, callAt)))) return "goes offline before the call";
  const handle = ts.isVariableDeclaration(call.parent) && ts.isIdentifier(call.parent.name) ? call.parent.name.text : null;
  const setsHandleOffline = (node: ts.Node): boolean =>
    (handle !== null &&
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      ts.isIdentifier(node.expression.expression) &&
      node.expression.expression.text === handle &&
      node.expression.name.text === "set" &&
      node.arguments[0]?.kind === ts.SyntaxKind.FalseKeyword) ||
    ts.forEachChild(node, setsHandleOffline) === true;
  const offlineIn = (arg: ts.Expression): boolean => GOES_OFFLINE.test(stripTsComments(arg.getText(file))) || setsHandleOffline(arg);
  if (beforeAlls.some((b) => b.arguments.some(offlineIn))) return "goes offline in a beforeAll";
  return null;
}

describe("minor 947 — every caller calls stubOnline after its own afterEach", () => {
  it("minor 947: the order rule", () => {
    expect(orderProblem("x.test.ts", "afterEach(() => cleanupApp());\nconst online = stubOnline();")).toBeNull();
    expect(orderProblem("x.test.ts", "const online = stubOnline();\nafterEach(() => cleanupApp());")).toBe("called before the file's first top-level afterEach");
    expect(
      orderProblem("x.test.ts", "beforeEach(() => onlineManager.setOnline(false));\nafterEach(() => cleanupApp());\nconst online = stubOnline();"),
    ).toBe("goes offline before the call");
  });

  it("minor 1236: an indented top-level afterEach after the call is found", () => {
    expect(orderProblem("x.test.ts", "const online = stubOnline();\n  afterEach(() => cleanupApp());")).toBe(
      "called before the file's first top-level afterEach",
    );
  });

  it("minor 1236: a spied navigator.onLine or an offline event before the call goes offline", () => {
    for (const offline of ['vi.spyOn(navigator, "onLine", "get").mockReturnValue(false)', 'window.dispatchEvent(new Event("offline"))']) {
      const sample = `beforeEach(() => ${offline});\nafterEach(() => cleanupApp());\nconst online = stubOnline();`;
      expect(orderProblem("x.test.ts", sample), offline).toBe("goes offline before the call");
    }
  });

  it("minor 1236: a beforeAll that goes offline is found wherever it is", () => {
    const sample = "afterEach(() => cleanupApp());\nconst online = stubOnline();\nbeforeAll(() => onlineManager.setOnline(false));";
    expect(orderProblem("x.test.ts", sample)).toBe("goes offline in a beforeAll");
  });

  it("final review: the stub's own handle set offline in a beforeAll is found", () => {
    for (const sample of [
      "afterEach(() => cleanupApp());\nconst online = stubOnline();\ndescribe('x', () => { beforeAll(() => online.set(false)); });",
      "afterEach(() => cleanupApp());\nconst net = stubOnline();\nbeforeAll(() => {\n  net.set(false);\n});",
    ]) {
      expect(orderProblem("x.test.ts", sample), sample).toBe("goes offline in a beforeAll");
    }
    // Online again, or another object's set(false), is not.
    for (const sample of [
      "afterEach(() => cleanupApp());\nconst online = stubOnline();\nbeforeAll(() => online.set(true));",
      "afterEach(() => cleanupApp());\nconst online = stubOnline();\nbeforeAll(() => toggle.set(false));",
    ]) {
      expect(orderProblem("x.test.ts", sample), sample).toBeNull();
    }
  });

  it("minor 1236: a bare set(false) on something else is not going offline", () => {
    expect(orderProblem("x.test.ts", "const toggle = { set() {} };\ntoggle.set(false);\nafterEach(() => {});\nstubOnline();")).toBeNull();
  });

  it("minor 947: every caller in src follows it", () => {
    const src = join(dirname(fileURLToPath(import.meta.url)), "..");
    const callers = filesUnder(src, /\.test\.tsx?$/)
      .filter((path) => relative(src, path) !== "test/onlineStub.test.ts")
      .map((path) => ({ path: relative(src, path), source: readFileSync(path, "utf8") }))
      .filter(({ source }) => source.includes("stubOnline("));
    expect(callers.length).toBeGreaterThanOrEqual(28);
    const problems = callers.flatMap(({ path, source }) => {
      const problem = orderProblem(path, source);
      return problem === null ? [] : [`${path}: ${problem}`];
    });
    expect(problems).toEqual([]);
  });
});
