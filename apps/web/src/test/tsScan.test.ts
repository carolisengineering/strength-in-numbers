import ts from "typescript";
import { describe, expect, it } from "vitest";

import { declarationOf, importBindings, lineOf, parseSource } from "./tsScan";

/** Every identifier named `name` in `file` that is not itself a declaration's name, in source order. */
function usesOf(file: ts.SourceFile, name: string): ts.Identifier[] {
  const found: ts.Identifier[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && node.text === name) {
      const parent = node.parent;
      const declares =
        (ts.isVariableDeclaration(parent) || ts.isParameter(parent) || ts.isBindingElement(parent) || ts.isFunctionDeclaration(parent)) &&
        parent.name === node;
      if (!declares) found.push(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

describe("minor 1245 — declarationOf", () => {
  it("minor 1245: a parameter shadows an outer const", () => {
    const file = parseSource("x.ts", "const c = 1;\nfunction f(c: number) {\n  return c;\n}");
    const [use] = usesOf(file, "c");
    const declaration = declarationOf(use!);
    expect(declaration !== undefined && ts.isParameter(declaration)).toBe(true);
    expect(lineOf(file, declaration!)).toBe(2);
  });

  it("minor 1245: a destructured name resolves to its binding element", () => {
    const file = parseSource("x.ts", "const { getById } = client;\ngetById(id);");
    const declaration = declarationOf(usesOf(file, "getById")[0]!);
    expect(declaration !== undefined && ts.isBindingElement(declaration)).toBe(true);
  });

  it("minor 1245: a use before its const in the same block resolves", () => {
    const file = parseSource("x.ts", "function f() {\n  const g = () => late;\n  const late = 2;\n}");
    const declaration = declarationOf(usesOf(file, "late")[0]!);
    expect(declaration !== undefined && ts.isVariableDeclaration(declaration)).toBe(true);
    expect(lineOf(file, declaration!)).toBe(3);
  });

  it("minor 1245: a name declared in a sibling function is not in scope", () => {
    const file = parseSource("x.ts", "function a() { const n = 1; }\nfunction b() { return n; }");
    expect(declarationOf(usesOf(file, "n")[0]!)).toBeUndefined();
  });

  it("minor 1245: importBindings reads an aliased and a namespace import, and leaves out import type", () => {
    const file = parseSource("x.ts", 'import { a as b } from "x";\nimport * as ns from "y";\nimport type { T } from "z";\nimport D from "w";');
    expect(Object.fromEntries(importBindings(file))).toEqual({
      b: { spec: "x", imported: "a" },
      ns: { spec: "y", imported: "*" },
      D: { spec: "w", imported: "default" },
    });
  });
});
