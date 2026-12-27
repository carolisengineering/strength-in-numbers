import { TELEMETRY_EVENTS } from "@sin/core";
import ts from "typescript";
import { describe, expect, it } from "vitest";

import { importBindings, lineOf, parseSource } from "../test/tsScan";

// Spec 13.2 AC26: every `track()` call names an event in `@sin/core`'s table and only properties its rule knows, so a
// new call or prop can't reach the API unread. Test files, the test helpers and `track.ts` itself are left out.
const sources = import.meta.glob(
  ["../**/*.ts", "../**/*.tsx", "!../**/*.test.ts", "!../**/*.test.tsx", "!../test/**", "!./track.ts"],
  { query: "?raw", import: "default", eager: true },
) as Record<string, string>;

interface ReadCall {
  readonly where: string;
  readonly name: string;
  readonly keys: readonly string[];
}

/** `cond ? { … } : { … }` (each branch an object literal, parentheses allowed): the literals, else null. */
function literalBranches(expression: ts.Expression): ts.ObjectLiteralExpression[] | null {
  const inner = ts.isParenthesizedExpression(expression) ? expression.expression : expression;
  if (!ts.isConditionalExpression(inner)) return null;
  const branches = [inner.whenTrue, inner.whenFalse].map((b) => (ts.isParenthesizedExpression(b) ? b.expression : b));
  return branches.every(ts.isObjectLiteralExpression) ? (branches as ts.ObjectLiteralExpression[]) : null;
}

/** Every call of a name bound to `track` from `…/observability/track`, read, or named as a problem. */
function scan(fileName: string, code: string): { calls: ReadCall[]; problems: string[] } {
  const file = parseSource(fileName, code);
  const local = [...importBindings(file)]
    .filter(([, b]) => b.imported === "track" && /(^|\/)observability\/track$|^\.\/track$/.test(b.spec))
    .map(([name]) => name);
  const calls: ReadCall[] = [];
  const problems: string[] = [];
  if (local.length === 0) return { calls, problems };
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && local.includes(node.expression.text)) {
      const where = `${fileName}:${lineOf(file, node)}`;
      const [first, second, ...rest] = node.arguments;
      if (first === undefined || !ts.isStringLiteralLike(first)) problems.push(`${where}: the event name is not a string literal`);
      else if (rest.length > 0) problems.push(`${where}: more than two arguments`);
      else if (second !== undefined && !ts.isObjectLiteralExpression(second)) problems.push(`${where}: the props are not an object literal`);
      else {
        const keys: string[] = [];
        const read = (literal: ts.ObjectLiteralExpression, spreadOk: boolean) => {
          for (const property of literal.properties) {
            if (ts.isPropertyAssignment(property) && ts.isIdentifier(property.name)) keys.push(property.name.text);
            else if (ts.isShorthandPropertyAssignment(property)) keys.push(property.name.text);
            else if (spreadOk && ts.isSpreadAssignment(property) && literalBranches(property.expression) !== null)
              for (const branch of literalBranches(property.expression)!) read(branch, false);
            else problems.push(`${where}: a prop that is not a plain identifier key (a spread, a computed or quoted key)`);
          }
        };
        if (second !== undefined) read(second, true);
        calls.push({ where, name: first.text, keys });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return { calls, problems };
}

function knownKeys(name: string): Set<string> | null {
  const rule = TELEMETRY_EVENTS[name];
  if (rule === undefined) return null;
  return new Set([
    ...Object.keys(rule.labels ?? {}),
    ...(rule.timing === undefined ? [] : [rule.timing]),
    ...(rule.dropped ?? []),
    ...(rule.status === undefined ? [] : ["status"]),
  ]);
}

/** What the table refuses in a set of read calls. */
function refusals(calls: readonly ReadCall[]): string[] {
  return calls.flatMap((call) => {
    const known = knownKeys(call.name);
    if (known === null) return [`${call.where}: ${call.name} is not in TELEMETRY_EVENTS`];
    return call.keys.filter((key) => !known.has(key)).map((key) => `${call.where}: ${call.name} has no "${key}"`);
  });
}

const all = Object.entries(sources).map(([path, code]) => scan(path, code));
const calls = all.flatMap((r) => r.calls);

describe("13.2 AC26 — every track() call matches the table", () => {
  it("every call can be read: a literal name and an object literal of plain keys (a `c ? { … } : { … }` spread is read too)", () => {
    expect(all.flatMap((r) => r.problems)).toEqual([]);
  });

  it("every event is in TELEMETRY_EVENTS and every prop is one its rule knows", () => {
    expect(refusals(calls)).toEqual([]);
  });

  it("reads the app's calls (at least 40), so a broken glob can't pass empty", () => {
    expect(calls.length).toBeGreaterThanOrEqual(40);
  });

  // Spelled apart, so a reader of this file never sees them as calls.
  const T = "tr" + "ack";
  const sample = (call: string) => scan("sample.ts", `import { ${T} } from "../observability/${T}";\n${call};\n`);

  it.each([`${T}(name)`, `${T}("set_logged", props)`, `${T}("set_logged", { ...p })`])("the scanner refuses %s", (call) => {
    expect(sample(call).problems).toHaveLength(1);
  });

  it("the scanner reads a conditional spread of literals, and refuses one with a key its rule doesn't know", () => {
    const read = sample(`${T}("workout_finished", { queued, ...(queued ? { waitedMs: 1 } : {}) })`);
    expect(read.problems).toEqual([]);
    expect(refusals(read.calls)).toEqual([]);
    expect(refusals(sample(`${T}("workout_finished", { ...(q ? { colour: 1 } : {}) })`).calls)).toEqual([
      'sample.ts:2: workout_finished has no "colour"',
    ]);
    expect(sample(`${T}("workout_finished", { ...(q ? p : {}) })`).problems).toHaveLength(1);
  });

  it("the scanner refuses an event the table doesn't have, and a prop its rule doesn't know", () => {
    expect(refusals(sample(`${T}("nope")`).calls)).toEqual(["sample.ts:2: nope is not in TELEMETRY_EVENTS"]);
    expect(refusals(sample(`${T}("set_logged", { colour: "x" })`).calls)).toEqual(['sample.ts:2: set_logged has no "colour"']);
  });
});
