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
/** The hooks that hand out the workout client; any other `use…Client()` hands out another client. */
const CLIENT_HOOKS = new Set(["useWorkoutClient", "useEditWorkoutClient"]);

const unwrap = (node: ts.Expression): ts.Expression =>
  ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node) ? unwrap(node.expression) : node;

/** Whether a type's text names another client (`HevyClient`, `Pick<RoutineClient, …>`), never the workout client. */
const namesOtherClient = (type: ts.TypeNode | undefined): boolean =>
  type !== undefined && !/\bWorkoutClient\b/.test(type.getText()) && /\w+Client\b/.test(type.getText());

/** Whether `node` is a call of a `use…Client()` hook other than the workout client's. */
const isOtherClientCall = (node: ts.Expression): boolean => {
  const inner = unwrap(node);
  return ts.isCallExpression(inner) && ts.isIdentifier(inner.expression) && /^use\w*Client$/.test(inner.expression.text) && !CLIENT_HOOKS.has(inner.expression.text);
};

/** Whether a variable or parameter holds another client: typed as one, or set from another client's hook or holder. */
function holdsOtherClient(declaration: ts.Node | undefined, seen = new Set<ts.Node>()): boolean {
  if (declaration === undefined || seen.has(declaration)) return false;
  seen.add(declaration);
  if (!ts.isVariableDeclaration(declaration) && !ts.isParameter(declaration)) return false;
  if (namesOtherClient(declaration.type)) return true;
  const init = declaration.initializer === undefined ? undefined : unwrap(declaration.initializer);
  if (init === undefined) return false;
  return isOtherClientCall(init) || (ts.isIdentifier(init) && holdsOtherClient(declarationOf(init), seen));
}

/** Whether a read's receiver (`x` in `x.getById(…)`) is traced to another client. */
const isOtherClient = (receiver: ts.Expression): boolean => {
  const inner = unwrap(receiver);
  return isOtherClientCall(inner) || (ts.isIdentifier(inner) && holdsOtherClient(declarationOf(inner)));
};

/** Whether a bare `getById` / `getActive` names a method destructured from another client. */
function destructuredFromOtherClient(name: ts.Identifier): boolean {
  const declaration = declarationOf(name);
  if (declaration === undefined || !ts.isBindingElement(declaration)) return false;
  const holder = declaration.parent.parent; // binding element → object binding pattern → its variable or parameter
  if (ts.isParameter(holder)) return namesOtherClient(holder.type);
  if (!ts.isVariableDeclaration(holder)) return false;
  return namesOtherClient(holder.type) || (holder.initializer !== undefined && isOtherClient(holder.initializer));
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
 * Minor 1245: every `x.getActive(…)` / `x.getById(…)` (or `?.`) and bare `getActive(…)` / `getById(…)` is a workout
 * read, unless its client is traced to another one: a `use…Client()` hook other than `useWorkoutClient` /
 * `useEditWorkoutClient`, or a variable or parameter typed as another `…Client`. A client the scan can't trace (from
 * an options object, props, `this`, a factory) still counts (final review). `ungated` holds `<fileName>:<line>`.
 */
function readsOutsideGate(fileName: string, code: string): { gated: number; ungated: string[] } {
  const file = parseSource(fileName, code);
  let gated = 0;
  const ungated: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const isRead =
        (ts.isPropertyAccessExpression(callee) && READS.has(callee.name.text) && !isOtherClient(callee.expression)) ||
        (ts.isIdentifier(callee) && READS.has(callee.text) && !destructuredFromOtherClient(callee));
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

describe("minor 1245 — another client's reads are not workout reads", () => {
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

  it("final review: a client the scan can't trace is still a workout read", () => {
    for (const sample of [
      "function f(target) { const { client } = target; return client.getById(id); }",
      "function f(props) { return props.client.getActive(); }",
      "class A { run() { return this.client.getById(id); } }",
      "function f(c) { return c.getById(id); }",
      "const client = makeClient();\nclient.getById(id);",
      "let client;\nclient = useWorkoutClient();\nclient.getById(id);",
    ]) {
      expect(readsOutsideGate("x.ts", sample).ungated, sample).toHaveLength(1);
    }
  });

  it("final review: a client traced to another client hook or typed as another client is no workout read", () => {
    for (const sample of [
      "function f(c: HevyClient) { return c.getById(id); }",
      "const hevy: RoutineClient = make();\nhevy.getById(id);",
      "useHevyClient().getById(id);",
      "const { getById } = useHevyClient();\ngetById(id);",
      "function f({ getById }: HevyClient) { return getById(id); }",
    ]) {
      expect(readsOutsideGate("x.ts", sample), sample).toEqual({ gated: 0, ungated: [] });
    }
  });
});
