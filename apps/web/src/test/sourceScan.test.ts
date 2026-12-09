import { describe, expect, it } from "vitest";

import { cssRuleBody, importsOf, readSource, stripTsComments } from "./sourceScan";

describe("cssRuleBody", () => {
  const css = [
    ".rowName { color: blue; }",
    "/* .row { color: red; } */",
    ".row { gap: 4px; }",
    ".a, .b { margin: 0; }",
  ].join("\n");

  it("finds the rule whose selector is exactly the one asked for, not one it is a prefix of", () => {
    expect(cssRuleBody(css, ".row")).toBe(" gap: 4px; ");
    expect(cssRuleBody(css, ".rowName")).toBe(" color: blue; ");
  });

  it("skips a commented-out rule", () => {
    expect(() => cssRuleBody("/* .row { color: red; } */", ".row")).toThrow('no rule ".row"'); // minor 948
  });

  it("does not match one member of a selector list", () => {
    expect(() => cssRuleBody(css, ".a")).toThrow('no rule ".a"'); // minor 948
    expect(cssRuleBody(css, ".a, .b")).toBe(" margin: 0; ");
  });
});

describe("minor 944 — cssRuleBody reads top-level rules only", () => {
  it("minor 944: a rule inside an at-rule never wins over the top-level one", () => {
    expect(cssRuleBody("@media (min-width: 1px) { .x { color: red; } .row { gap: 0 } } .row { gap: 4px }", ".row")).toBe(" gap: 4px ");
  });

  it("minor 944: a block-less at-rule is skipped", () => {
    expect(cssRuleBody('@import url("a.css");\n.row { gap: 4px; }', ".row")).toBe(" gap: 4px; ");
  });
});

describe("minor 948 — cssRuleBody throws on a missing rule", () => {
  it("minor 948: a misspelled selector throws instead of reading as an empty rule", () => {
    expect(() => cssRuleBody(".row { gap: 4px; }", ".rwo")).toThrow('no rule ".rwo"');
  });
});

describe("stripTsComments", () => {
  it("drops block and line comments and keeps a URL in a string", () => {
    const source = ['/** doc */ const a = 1; // trailing', 'const url = "https://api.hevyapp.com/v1";', "/*", " * block", " */"].join("\n");
    expect(stripTsComments(source)).toBe([" const a = 1; ", 'const url = "https://api.hevyapp.com/v1";', ""].join("\n"));
  });
});

describe("importsOf", () => {
  it("reads named, default and type-only imports, and re-exports, with their names", () => {
    const source = [
      'import { a, type B } from "./one";',
      'import type { C } from "../two";',
      'import D from "three";',
      'export { e as f } from "./four";',
      'export * from "./five";',
      "export const g = 1;",
    ].join("\n");
    expect(importsOf(source)).toEqual([
      { spec: "./one", typeOnly: false, names: ["a", "B"] },
      { spec: "../two", typeOnly: true, names: ["C"] },
      { spec: "three", typeOnly: false, names: ["D"] },
      { spec: "./four", typeOnly: false, names: ["e as f"] },
      { spec: "./five", typeOnly: false, names: ["*"] },
    ]);
  });
});

describe("minor 943 — importsOf reads a default binding beside braces, and inline type-only imports", () => {
  it("minor 943: a default before braces is a name, and all-type braces are type-only", () => {
    const source = [
      'import D, { a } from "./six";',
      'import { type E, type F } from "./seven";',
      'import G, { type H } from "./eight";',
      'import { type I, j } from "./nine";',
    ].join("\n");
    expect(importsOf(source)).toEqual([
      { spec: "./six", typeOnly: false, names: ["D", "a"] },
      { spec: "./seven", typeOnly: true, names: ["E", "F"] },
      { spec: "./eight", typeOnly: false, names: ["G", "H"] },
      { spec: "./nine", typeOnly: false, names: ["I", "j"] },
    ]);
  });
});

describe("readSource", () => {
  it("reads a file relative to the calling module", () => {
    expect(readSource(import.meta.url, "./sourceScan.test.ts")).toContain('describe("readSource"');
  });
});
