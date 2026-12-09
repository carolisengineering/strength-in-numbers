import { readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

import { filesUnder } from "../../test/sourceScan";
import { callsNamed } from "../../test/tsScan";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "../..");
/** The client the gated reads call: the outbox's wrapper and the REST client's own definition. */
const EXEMPT = new Set(["features/workouts/outbox/queuedWorkoutClient.ts", "features/workouts/workoutClient.ts"]);

/**
 * Minor 833: each `x.getActive(…)` / `x.getById(…)` call in a file, gated when its nearest enclosing function is the read
 * passed to `readWhenRegroupIdle` (its third argument). A new workout read must go through the gate, or it can land a
 * half-saved order (Spec 10.8 AC7). `ungated` holds `<fileName>:<line>`.
 */
function readsOutsideGate(fileName: string, code: string): { gated: number; ungated: string[] } {
  let gated = 0;
  const ungated: string[] = [];
  for (const { call, line } of callsNamed(fileName, code, ["getActive", "getById"])) {
    if (!ts.isPropertyAccessExpression(call.expression)) continue;
    let fn: ts.Node | undefined = call.parent;
    while (fn !== undefined && !ts.isFunctionLike(fn)) fn = fn.parent;
    const gate = fn?.parent;
    const isGate =
      fn !== undefined &&
      (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) &&
      gate !== undefined &&
      ts.isCallExpression(gate) &&
      ts.isIdentifier(gate.expression) &&
      gate.expression.text === "readWhenRegroupIdle" &&
      gate.arguments[2] === fn;
    if (isGate) gated += 1;
    else ungated.push(`${fileName}:${line}`);
  }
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
    expect(readsOutsideGate("x.ts", "const q = { queryFn: () => client.getById(id) };")).toEqual({ gated: 0, ungated: ["x.ts:1"] });
  });

  it("Review Focus 3: a wrapped gated read, and one in a nested callback, are gated", () => {
    for (const sample of [
      "readWhenRegroupIdle(\n  queryClient,\n  WORKOUT_KEYS.detail(id),\n  () => client.getById(id),\n  context,\n);",
      "readWhenRegroupIdle(qc, key, () => client.getById(id).then((d) => d), context);",
    ]) {
      expect(readsOutsideGate("x.ts", sample), sample).toEqual({ gated: 1, ungated: [] });
    }
  });

  it("minor 833: an arrow in another argument is not the gate", () => {
    expect(readsOutsideGate("x.ts", "readWhenRegroupIdle(qc, () => client.getActive(), read, context);").ungated).toHaveLength(1);
  });
});
