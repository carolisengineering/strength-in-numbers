import { readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

import { filesUnder } from "../../test/sourceScan";
import { declarationOf, lineOf, parseSource } from "../../test/tsScan";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "../..");
/** The client the gated reads call: the outbox's wrapper and the REST client's own definition. */
const EXEMPT = new Set(["features/workouts/outbox/queuedWorkoutClient.ts", "features/workouts/workoutClient.ts"]);

const READS = new Set(["getActive", "getById"]);
const CLIENT_HOOKS = new Set(["useWorkoutClient", "useEditWorkoutClient"]);

const unwrap = (node: ts.Expression): ts.Expression =>
  ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node) ? unwrap(node.expression) : node;

/** Whether `node` is a call of one of the workout-client hooks. */
const isClientCall = (node: ts.Expression): boolean => {
  const inner = unwrap(node);
  return ts.isCallExpression(inner) && ts.isIdentifier(inner.expression) && CLIENT_HOOKS.has(inner.expression.text);
};

/**
 * Minor 1245: whether a declaration holds a workout client: a variable set from `useWorkoutClient()` /
 * `useEditWorkoutClient()` (or from another client), or a variable or parameter whose type names `WorkoutClient`.
 */
function holdsClient(declaration: ts.Node | undefined, seen = new Set<ts.Node>()): boolean {
  if (declaration === undefined || seen.has(declaration)) return false;
  seen.add(declaration);
  if (!ts.isVariableDeclaration(declaration) && !ts.isParameter(declaration)) return false;
  if (declaration.type !== undefined && /\bWorkoutClient\b/.test(declaration.type.getText())) return true;
  const init = declaration.initializer === undefined ? undefined : unwrap(declaration.initializer);
  if (init === undefined) return false;
  if (isClientCall(init)) return true;
  return ts.isIdentifier(init) && holdsClient(declarationOf(init), seen);
}

/** Whether a read's receiver (`x` in `x.getById(…)`) is a workout client. */
const isClient = (receiver: ts.Expression): boolean => {
  const inner = unwrap(receiver);
  return isClientCall(inner) || (ts.isIdentifier(inner) && holdsClient(declarationOf(inner)));
};

/** Whether a bare `getById` / `getActive` names a method destructured from a workout client. */
function destructuredFromClient(name: ts.Identifier): boolean {
  const declaration = declarationOf(name);
  if (declaration === undefined || !ts.isBindingElement(declaration)) return false;
  const holder = declaration.parent.parent; // binding element → object binding pattern → its variable or parameter
  if (ts.isParameter(holder)) return holder.type !== undefined && /\bWorkoutClient\b/.test(holder.type.getText());
  if (!ts.isVariableDeclaration(holder)) return false;
  if (holder.type !== undefined && /\bWorkoutClient\b/.test(holder.type.getText())) return true;
  return holder.initializer !== undefined && isClient(holder.initializer);
}

/** Whether `node` lies in the read a `readWhenRegroupIdle(…)` call is passed as its third argument. */
function insideGate(node: ts.Node): boolean {
  for (let child = node, parent = node.parent; parent !== undefined; child = parent, parent = parent.parent) {
    if (ts.isCallExpression(parent) && ts.isIdentifier(parent.expression) && parent.expression.text === "readWhenRegroupIdle" && parent.arguments[2] === child) {
      return true;
    }
  }
  return false;
}

/**
 * Minor 833: each workout read in a file, gated when it lies in the read passed to `readWhenRegroupIdle` (its third
 * argument). A new workout read must go through the gate, or it can land a half-saved order (Spec 10.8 AC7).
 * Minor 1245: a read is `x.getActive(…)` / `x.getById(…)` (or `?.`) whose `x` is a workout client, or a bare
 * `getActive(…)` / `getById(…)` destructured from one; any other `getById` is not a workout read. `ungated` holds
 * `<fileName>:<line>`.
 */
function readsOutsideGate(fileName: string, code: string): { gated: number; ungated: string[] } {
  const file = parseSource(fileName, code);
  let gated = 0;
  const ungated: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const isRead =
        (ts.isPropertyAccessExpression(callee) && READS.has(callee.name.text) && isClient(callee.expression)) ||
        (ts.isIdentifier(callee) && READS.has(callee.text) && destructuredFromClient(callee));
      if (isRead) {
        if (insideGate(node)) gated += 1;
        else ungated.push(`${fileName}:${lineOf(file, node)}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return { gated, ungated };
}

describe("minor 833 — every workout read waits for the regroup queue (Spec 10.8 AC7)", () => {
  it("minor 833: every getActive / getById call in the app's sources is inside readWhenRegroupIdle's read", () => {
    const files = filesUnder(SRC, /\.tsx?$/)
      .map((path) => relative(SRC, path))
      .filter((path) => !/\.test\.tsx?$/.test(path) && !path.startsWith("test/") && !EXEMPT.has(path));
    let gated = 0;
    const ungated: string[] = [];
    for (const path of files) {
      const result = readsOutsideGate(path, readFileSync(join(SRC, path), "utf8"));
      gated += result.gated;
      ungated.push(...result.ungated);
    }
    expect(ungated).toEqual([]);
    expect(gated).toBe(4); // queries.ts ×3 and hevy/send/workoutDetailOnce.ts
  });

  it("minor 833: an ungated read is found", () => {
    // Each sample declares its client: since minor 1245 a read is keyed on the workout client.
    expect(readsOutsideGate("x.ts", "const client = useWorkoutClient();\nconst q = { queryFn: () => client.getById(id) };")).toEqual({
      gated: 0,
      ungated: ["x.ts:2"],
    });
  });

  it("Review Focus 3: a wrapped gated read, and one in a nested callback, are gated", () => {
    for (const sample of [
      "const client = useWorkoutClient();\nreadWhenRegroupIdle(\n  queryClient,\n  WORKOUT_KEYS.detail(id),\n  () => client.getById(id),\n  context,\n);",
      "const client = useWorkoutClient();\nreadWhenRegroupIdle(qc, key, () => client.getById(id).then((d) => d), context);",
    ]) {
      expect(readsOutsideGate("x.ts", sample), sample).toEqual({ gated: 1, ungated: [] });
    }
  });

  it("minor 833: an arrow in another argument is not the gate", () => {
    expect(
      readsOutsideGate("x.ts", "const client = useWorkoutClient();\nreadWhenRegroupIdle(qc, () => client.getActive(), read, context);").ungated,
    ).toHaveLength(1);
  });
});

describe("minor 1245 — reads are keyed on the workout client", () => {
  it("minor 1245: a read through a name destructured from the client is found", () => {
    expect(readsOutsideGate("x.ts", "const { getById } = useWorkoutClient();\nconst q = () => getById(id);")).toEqual({
      gated: 0,
      ungated: ["x.ts:2"],
    });
  });

  it("minor 1245: a read in a callback nested inside the gate's read is gated", () => {
    const sample =
      "const client = useWorkoutClient();\nreadWhenRegroupIdle(qc, key, () => Promise.all(ids.map((id) => client.getById(id))), ctx);";
    expect(readsOutsideGate("x.ts", sample)).toEqual({ gated: 1, ungated: [] });
  });

  it("minor 1245: another client's getById is no workout read", () => {
    expect(readsOutsideGate("x.ts", "const hevy = useHevyClient();\nhevy.getById(id);")).toEqual({ gated: 0, ungated: [] });
  });

  it("minor 1245: a parameter typed as the workout client is a client", () => {
    expect(readsOutsideGate("x.ts", 'function f(c: Pick<WorkoutClient, "getById">) { return c.getById(id); }')).toEqual({
      gated: 0,
      ungated: ["x.ts:1"],
    });
  });
});
