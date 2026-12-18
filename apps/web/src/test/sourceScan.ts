import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Source-scan helpers for the tripwire tests (Spec 17.0 roles, fonts, contrast, harness isolation): one file
 * walk and one comment stripper, so every scan sees the same file set. Mirrors `scripts/assert-css-tokens.mjs`.
 */

/** Every file under `dir` whose name matches `match` (depth-first, `node_modules` skipped). */
export function filesUnder(dir: string, match: RegExp, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules") continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) filesUnder(path, match, out);
    else if (match.test(name)) out.push(path);
  }
  return out;
}

/** Strip `/* … *\/` comments so a documented value in a comment is not a hit. */
export const stripCssComments = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, "");

/** Every stylesheet under `dir`, read and comment-stripped. */
export function stylesheets(dir: string): Array<{ path: string; css: string }> {
  return filesUnder(dir, /\.css$/).map((path) => ({ path, css: stripCssComments(readFileSync(path, "utf8")) }));
}

/** A file read as text, by its path relative to the calling module (`readSource(import.meta.url, "./X.module.css")`). */
export function readSource(metaUrl: string, relativePath: string): string {
  return readFileSync(join(dirname(fileURLToPath(metaUrl)), relativePath), "utf8");
}

/**
 * The declarations of the first **top-level** rule whose selector text is exactly `selector`, comments stripped. A
 * rule inside an at-rule (`@media`, `@supports`) is never read (minor 944). Throws `no rule "<selector>"` when there
 * is none, so a check that a rule is gone is a `toThrow` (minor 948). Exact: `.row` never finds `.rowName`, and `.a`
 * never finds `.a, .b`.
 */
export function cssRuleBody(css: string, selector: string): string {
  const text = stripCssComments(css);
  let i = 0;
  while (i < text.length) {
    let end = i;
    while (end < text.length && text[end] !== "{" && text[end] !== ";") end++;
    if (end >= text.length) break;
    const prelude = text.slice(i, end).trim();
    if (text[end] === ";") {
      i = end + 1; // a block-less at-rule (`@import …;`)
      continue;
    }
    let depth = 1;
    let close = end + 1;
    while (close < text.length && depth > 0) {
      if (text[close] === "{") depth++;
      else if (text[close] === "}") depth--;
      close++;
    }
    if (!prelude.startsWith("@") && prelude === selector) return text.slice(end + 1, close - 1);
    i = close;
  }
  throw new Error(`no rule "${selector}"`);
}

/** A `/` after one of these code characters, an arrow's `=>` or one of `REGEX_AFTER_WORD` starts a regex literal. */
const REGEX_AFTER = new Set(["(", ",", "=", ":", "[", "!", "&", "|", "?", "{", "}", ";"]);
/** Keywords a regex literal may follow (after any other word, a `/` divides). */
const REGEX_AFTER_WORD = new Set(["return", "typeof", "case", "in", "of", "void", "delete", "throw", "new", "instanceof", "yield", "await", "else", "do"]);

/** A URL scheme and its colon, ending the text before a `//` that is kept (minor 1238). */
const URL_SCHEME_BEFORE = /(?<![\w.$])(?:https?|wss?|ftp|file|mailto):$/i;

type ScanFrame = { kind: "template" } | { kind: "expr"; depth: number };

/**
 * Refactor 2 PR 8a: a lookup's result, or a throw naming what was looked for when it missed (`null`, `undefined`, `""`
 * or an `indexOf`'s `-1`), so a check against a rule or marker that is gone can't pass on nothing.
 */
export function found<T>(value: T | null | undefined | "" | -1, what: string): T {
  if (value === null || value === undefined || value === "" || value === -1) throw new Error(`not found: ${what}`);
  return value as T;
}

/**
 * Refactor 2 PR 8a (moved from two a11y tests): whether `selector`, alone or in any rule's top-level selector list
 * (`:where(a, b)` keeps its own commas), carries `min-height: var(--tap-target-min)`. Comments are ignored. Throws
 * when there is no stylesheet (`css` undefined), as the two copies did.
 */
export function hasTapTarget(css: string | undefined, selector: string): boolean {
  if (css === undefined) throw new Error("no stylesheet");
  const source = stripCssComments(css);
  return [...source.matchAll(/([^{}]+)\{([^}]*)\}/g)].some(
    ([, selectors = "", body = ""]) =>
      selectors.split(/,(?![^(]*\))/).some((s) => s.trim() === selector) && /min-height:\s*var\(--tap-target-min\)/.test(body),
  );
}

/**
 * Block comments and `//` line comments. Comments only: strings, template text and regex literals are copied whole
 * (minor 945). A `//` right after a URL scheme (`http:`, `https:`, `ws:`, `wss:`, `ftp:`, `file:`, `mailto:`) is
 * kept, for a URL in JSX text; after any other colon (`key:// note`) it starts a comment (minor 1238), so a URL in JSX
 * text with a scheme off that list (`chrome://settings`) loses the rest of its line (final review). A quote in JSX
 * text can mislead the reader up to its line's end, because a `"` or `'` string also ends at a newline: a `//` later
 * on that line is kept and a backtick on it is hidden (minor 1240).
 */
export function stripTsComments(source: string): string {
  const n = source.length;
  const frames: ScanFrame[] = []; // the open templates and `${…}` expressions, innermost last
  let out = "";
  let last = ""; // the last code character, whitespace and comments skipped
  let before = ""; // the code character before `last`, so `=>` can be told from a plain `>`
  let word = ""; // the identifier that ends at `last`, if it is one
  let spaced = false;
  const code = (c: string) => {
    if (/\s/.test(c)) {
      spaced = true;
      return;
    }
    word = /[\w$]/.test(c) ? (!spaced && /[\w$]/.test(last) ? word + c : c) : "";
    before = last;
    last = c;
    spaced = false;
  };
  let i = 0;
  while (i < n) {
    const c = source[i]!;
    const next = source[i + 1];
    const top = frames[frames.length - 1];
    if (top?.kind === "template") {
      if (c === "\\") {
        out += source.slice(i, i + 2);
        i += 2;
      } else if (c === "`") {
        out += c;
        i++;
        frames.pop();
        code(c);
      } else if (c === "$" && next === "{") {
        out += "${";
        i += 2;
        frames.push({ kind: "expr", depth: 0 });
        code("{");
      } else {
        out += c;
        i++;
      }
      continue;
    }
    if (c === "/" && next === "*") {
      const close = source.indexOf("*/", i + 2);
      if (close === -1) {
        // never closed: keep the rest, so a misread `/*` can't hide code from a scan (final review)
        out += source.slice(i);
        i = n;
      } else {
        i = close + 2;
      }
      continue;
    }
    if (c === "/" && next === "/") {
      if (URL_SCHEME_BEFORE.test(source.slice(Math.max(0, i - 12), i))) {
        out += "//";
        i += 2;
        code("/");
      } else {
        const newline = source.indexOf("\n", i);
        i = newline === -1 ? n : newline;
      }
      continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < n && source[j] !== c && source[j] !== "\n") j += source[j] === "\\" ? 2 : 1;
      if (source[j] === c) j++;
      out += source.slice(i, j);
      i = j;
      code(c);
      continue;
    }
    if (c === "`") {
      out += c;
      i++;
      frames.push({ kind: "template" });
      continue;
    }
    const arrow = last === ">" && before === "=";
    if (c === "/" && (last === "" || REGEX_AFTER.has(last) || arrow || REGEX_AFTER_WORD.has(word))) {
      let j = i + 1;
      let inClass = false;
      while (j < n && source[j] !== "\n") {
        const d = source[j];
        if (d === "\\") {
          j += 2;
          continue;
        }
        j++;
        if (d === "[") inClass = true;
        else if (d === "]") inClass = false;
        else if (d === "/" && !inClass) break;
      }
      out += source.slice(i, j);
      i = j;
      code("/");
      continue;
    }
    if (top?.kind === "expr" && c === "{") top.depth++;
    if (top?.kind === "expr" && c === "}") {
      if (top.depth === 0) {
        out += c;
        i++;
        frames.pop();
        continue;
      }
      top.depth--;
    }
    out += c;
    i++;
    code(c);
  }
  return out;
}

export interface ImportStatement {
  spec: string;
  /**
   * `import type …` or `export type … from`. Braces whose names all carry `type` are not: under
   * `verbatimModuleSyntax` such an import is emitted with empty braces, so the module still loads.
   */
  typeOnly: boolean;
  /**
   * The default binding, then the names inside the braces (a `type ` prefix dropped); or the namespace binding, or
   * `*`. `import D, { a }` is `["D", "a"]` (minor 943).
   */
  names: string[];
}

/**
 * Every `import … from "spec"`, `export { … } / * from "spec"`, side-effect `import "spec"` (no names) and dynamic
 * `import("spec")` with a string-literal argument (no names), in source order (minor 1231); a `typeof import("spec")`
 * is type-only (final review). A default beside a namespace binding is two names, `["D", "* as ns"]` (minor 1235).
 * Strip comments first.
 */
export function importsOf(source: string): ImportStatement[] {
  const fromPattern = /\b(?:import\s+(type\s+)?([^;"']*?)|export\s+(type\s+)?(\{[^}]*\}|\*(?:\s+as\s+\w+)?))\s+from\s+["']([^"']+)["']/g;
  const found: Array<{ index: number; statement: ImportStatement }> = [...source.matchAll(fromPattern)].map((m) => {
    const clause = m[2] ?? m[4]!;
    const brace = clause.indexOf("{");
    const head = (brace === -1 ? clause : clause.slice(0, brace)).split(",").map((n) => n.trim()).filter((n) => n !== "");
    const braced = brace === -1 ? [] : (/\{([^}]*)\}/.exec(clause)?.[1] ?? "").split(",").map((n) => n.trim()).filter((n) => n !== "");
    return {
      index: m.index,
      statement: {
        spec: m[5]!,
        typeOnly: m[1] !== undefined || m[3] !== undefined,
        names: [...head, ...braced.map((n) => n.replace(/^type\s+/, ""))],
      },
    };
  });
  for (const pattern of [/\bimport\s*(["'])([^"']+)\1/g, /\bimport\(\s*(["'])([^"']+)\1\s*\)/g]) {
    for (const m of source.matchAll(pattern)) {
      const typeOnly = /\btypeof\s+$/.test(source.slice(Math.max(0, m.index - 16), m.index));
      found.push({ index: m.index, statement: { spec: m[2]!, typeOnly, names: [] } });
    }
  }
  return found.sort((a, b) => a.index - b.index).map((f) => f.statement);
}
