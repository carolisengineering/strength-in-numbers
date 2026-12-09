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

/** Block comments and `//` line comments; a `//` after a colon is a URL's, not a comment. */
export const stripTsComments = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

export interface ImportStatement {
  spec: string;
  /** `import type …` or `export type … from`, or braces whose names all carry `type`, with no default (minor 943). */
  typeOnly: boolean;
  /**
   * The default binding, then the names inside the braces (a `type ` prefix dropped); or the namespace binding, or
   * `*`. `import D, { a }` is `["D", "a"]` (minor 943).
   */
  names: string[];
}

/** Every `import … from "spec"` and `export { … } / * from "spec"`, in source order. Strip comments first. */
export function importsOf(source: string): ImportStatement[] {
  const pattern = /\b(?:import\s+(type\s+)?([^;]*?)|export\s+(type\s+)?(\{[^}]*\}|\*(?:\s+as\s+\w+)?))\s+from\s+["']([^"']+)["']/g;
  return [...source.matchAll(pattern)].map((m) => {
    const clause = m[2] ?? m[4]!;
    const brace = clause.indexOf("{");
    const head = (brace === -1 ? clause : clause.slice(0, brace)).trim().replace(/,$/, "").trim();
    const braced = brace === -1 ? [] : (/\{([^}]*)\}/.exec(clause)?.[1] ?? "").split(",").map((n) => n.trim()).filter((n) => n !== "");
    const allType = braced.length > 0 && braced.every((n) => /^type\s+/.test(n));
    return {
      spec: m[5]!,
      typeOnly: m[1] !== undefined || m[3] !== undefined || (head === "" && allType),
      names: [...(head === "" ? [] : [head]), ...braced.map((n) => n.replace(/^type\s+/, ""))],
    };
  });
}
