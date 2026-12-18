import { describe, expect, it } from "vitest";

import { cssRuleBody, found, hasTapTarget, importsOf, readSource, stripTsComments } from "./sourceScan";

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

describe("minor 945 — stripTsComments keeps strings, templates and regex literals whole", () => {
  it("minor 945: a regex after an arrow or a keyword is read whole, so a backtick in it opens no template", () => {
    const source = ["const f = (s) => /`/.test(s); // note", 'const g = typeof /`/; // two', 'const h = "x";'].join("\n");
    expect(stripTsComments(source)).toBe(["const f = (s) => /`/.test(s); ", "const g = typeof /`/; ", 'const h = "x";'].join("\n"));
  });

  it("minor 945: an unclosed block comment keeps the rest of the file, as the old reader did", () => {
    const source = "const f = 1; /* never closed\nconst kept = localStorage;";
    expect(stripTsComments(source)).toBe(source);
  });

  it("minor 945: a glob in a string is kept", () => {
    const source = 'const glob = "./**/*.ts"; const after = 1;';
    expect(stripTsComments(source)).toBe(source);
  });

  it("minor 945: a protocol-relative host in a string is kept, and the comment after it goes", () => {
    expect(stripTsComments('const host = "//api.hevyapp.com/v1"; // note')).toBe('const host = "//api.hevyapp.com/v1"; ');
  });

  it("minor 945: a regex literal holding a quote and // is kept", () => {
    expect(stripTsComments("const re = /[\"']\\/\\//; const b = 2; // c")).toBe("const re = /[\"']\\/\\//; const b = 2; ");
  });

  it("minor 945: template text is kept, and a comment inside ${} goes", () => {
    expect(stripTsComments("const t = `a // b ${x /* c */} d`;")).toBe("const t = `a // b ${x } d`;");
  });

  it("minor 945: a division is not a regex", () => {
    expect(stripTsComments("const half = a / 2; // c")).toBe("const half = a / 2; ");
  });

  it("minor 945: a URL in JSX text keeps its //", () => {
    expect(stripTsComments("<a>see http://x.test</a>")).toBe("<a>see http://x.test</a>");
  });

  it("Review Focus 1: a quote in JSX text misleads one line at most", () => {
    expect(stripTsComments("<p>don't</p>\nconst g = \"./**/*.ts\"; // x")).toBe("<p>don't</p>\nconst g = \"./**/*.ts\"; ");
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
  // Under verbatimModuleSyntax `import { type E, type F } from "./seven"` is emitted as `import {} from "./seven"`, so
  // the module still loads: only `import type` / `export type` are type-only (final review).
  it("minor 943: a default before braces is a name, and all-type braces still load the module", () => {
    const source = [
      'import D, { a } from "./six";',
      'import { type E, type F } from "./seven";',
      'import G, { type H } from "./eight";',
      'import { type I, j } from "./nine";',
    ].join("\n");
    expect(importsOf(source)).toEqual([
      { spec: "./six", typeOnly: false, names: ["D", "a"] },
      { spec: "./seven", typeOnly: false, names: ["E", "F"] },
      { spec: "./eight", typeOnly: false, names: ["G", "H"] },
      { spec: "./nine", typeOnly: false, names: ["I", "j"] },
    ]);
  });
});

describe("minors 1231, 1235 — importsOf", () => {
  it("minor 1231: a side-effect import and a dynamic import are read, with no names", () => {
    const source = 'import "./a.css";\nimport { b } from "./b";\nconst c = await import("./c");';
    expect(importsOf(source)).toEqual([
      { spec: "./a.css", typeOnly: false, names: [] },
      { spec: "./b", typeOnly: false, names: ["b"] },
      { spec: "./c", typeOnly: false, names: [] },
    ]);
  });

  it("minor 1235: a default beside a namespace binding is two names", () => {
    expect(importsOf('import D, * as ns from "x";')).toEqual([{ spec: "x", typeOnly: false, names: ["D", "* as ns"] }]);
  });

  it("final review: typeof import(…) in a type is a type-only import", () => {
    expect(importsOf('type M = typeof import("./m");\nconst n = await import("./n");')).toEqual([
      { spec: "./m", typeOnly: true, names: [] },
      { spec: "./n", typeOnly: false, names: [] },
    ]);
  });
});

describe("minors 1238, 1240 — stripTsComments after a colon and in JSX text", () => {
  it("minor 1238: a // after a colon is kept only after a URL scheme", () => {
    expect(stripTsComments("const o = { key:// note\n};")).toBe("const o = { key:\n};");
    expect(stripTsComments("<a>see https://x.test</a>")).toBe("<a>see https://x.test</a>");
    expect(stripTsComments("<a>mailto://x</a>")).toBe("<a>mailto://x</a>");
  });

  it("final review: a scheme off the list in JSX text loses the rest of its line", () => {
    expect(stripTsComments("<a>chrome://settings</a>\n<b/>")).toBe("<a>chrome:\n<b/>");
  });

  it("minor 1240: a quote in JSX text misleads its own line too", () => {
    expect(stripTsComments("<p>don't // kept</p>")).toBe("<p>don't // kept</p>");
    expect(stripTsComments("<p>don't `x</p>\nconst a = 1; // c")).toBe("<p>don't `x</p>\nconst a = 1; ");
  });
});

describe("readSource", () => {
  it("reads a file relative to the calling module", () => {
    expect(readSource(import.meta.url, "./sourceScan.test.ts")).toContain('describe("readSource"');
  });
});

describe("refactor 2 PR 8a — found: a lookup that misses throws", () => {
  it("passes a found value through: a non-empty string, index 0 and a positive index", () => {
    expect(found("color: red;", ".a")).toBe("color: red;");
    expect(found(0, "marker")).toBe(0);
    expect(found(12, "marker")).toBe(12);
  });

  it.each([null, undefined, "", -1] as const)("throws naming what was looked for on %j", (miss) => {
    expect(() => found(miss, ".row")).toThrow("not found: .row");
  });
});

describe("refactor 2 PR 8a — hasTapTarget: a selector, in any top-level list, with the tap-target min-height", () => {
  const css = `/* .gone { min-height: var(--tap-target-min); } */
.a, :where(.b, .c) { min-height: var(--tap-target-min); }
.d { min-height: 2rem; }`;

  it("finds a selector anywhere in a list, and :where(…) keeps its own commas", () => {
    expect(hasTapTarget(css, ".a")).toBe(true);
    expect(hasTapTarget(css, ":where(.b, .c)")).toBe(true);
    expect(hasTapTarget(css, ".b")).toBe(false);
  });

  it("throws when there is no stylesheet", () => {
    expect(() => hasTapTarget(undefined, ".a")).toThrow("no stylesheet");
  });

  it("needs the tap-target min-height, and ignores comments", () => {
    expect(hasTapTarget(css, ".d")).toBe(false);
    expect(hasTapTarget(css, ".gone")).toBe(false);
  });
});
