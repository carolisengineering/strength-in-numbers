import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

import { parseSource } from "../../test/tsScan";

const here = (path: string) => resolve(__dirname, path);

/** The `useMutation({ … })` object literals inside the named function, in source order. */
function mutationOptions(file: string, fn: string): ts.ObjectLiteralExpression[] {
  const source = parseSource(file, readFileSync(here(file), "utf8"));
  const found: ts.ObjectLiteralExpression[] = [];
  const visit = (node: ts.Node, inside: boolean): void => {
    const enters = ts.isFunctionDeclaration(node) && node.name?.text === fn;
    if ((inside || enters) && ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "useMutation") {
      const arg = node.arguments[0];
      if (arg && ts.isObjectLiteralExpression(arg)) found.push(arg);
    }
    ts.forEachChild(node, (child) => visit(child, inside || enters));
  };
  visit(source, false);
  return found;
}

const metaOf = (options: ts.ObjectLiteralExpression): string | null => {
  const meta = options.properties.find((p) => p.name && ts.isIdentifier(p.name) && p.name.text === "meta");
  if (!meta) return null;
  return ts.isPropertyAssignment(meta) ? meta.initializer.getText() : meta.getText();
};

describe("06.6 AC20 — every live structure write tells the other tabs (scan)", () => {
  it.each([
    ["useWorkoutMutations.ts", "useStartWorkout"],
    ["useWorkoutMutations.ts", "useDeleteWorkout"],
    ["useWorkoutMutations.ts", "useAddExercise"],
    ["useWorkoutMutations.ts", "useRemoveExercise"],
  ])("%s %s carries meta: CROSS_TAB_ACTIVE", (file, fn) => {
    const options = mutationOptions(file, fn);
    expect(options).toHaveLength(1);
    expect(metaOf(options[0]!)).toBe("CROSS_TAB_ACTIVE");
  });

  it("the four section writes carry meta: CROSS_TAB_ACTIVE", () => {
    const options = mutationOptions("sections/useSectionMutations.ts", "useSectionMutations");
    expect(options).toHaveLength(4);
    expect(options.map(metaOf)).toEqual(Array(4).fill("CROSS_TAB_ACTIVE"));
  });

  it("Change time carries it only on the live screen", () => {
    const options = mutationOptions("changeTime/useChangeTime.ts", "useChangeTime");
    expect(options).toHaveLength(1);
    expect(metaOf(options[0]!)).toMatch(/^where === "live" \? CROSS_TAB_ACTIVE : undefined$/);
  });

  it("a regroup announces from its queue's stop, once something was saved", () => {
    const text = readFileSync(here("useRegroup.ts"), "utf8");
    expect(text).toMatch(/onStop: async \(\{ saved, failedChange \}\) => \{[\s\S]*?if \(saved\.length > 0\) announceActiveChanged\(queryClient\)/);
  });
});
