import { readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";

import ts from "typescript";
import { describe, expect, it } from "vitest";

/** The repo root, with a trailing slash. */
const ROOT = fileURLToPath(new URL("../../../../../", import.meta.url));
const SCANNED = ["apps/api/src", "apps/api/scripts", "packages/core/src", "apps/web/src"];
/** The only files that may name a `@sentry/` module: the API's sender (Phase A) and the web's (Phase B). */
const ALLOWED = new Set(["apps/api/src/error-tracking/sentry.ts", "apps/web/src/observability/sentryClient.ts"]);

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir).sort()) {
    if (name === "node_modules") continue;
    const path = `${dir}/${name}`;
    if (statSync(path).isDirectory()) sourceFiles(path, out);
    else if (/\.(?:ts|tsx|mts|mjs)$/.test(name) && !/\.d\.ts$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(path);
  }
  return out;
}

/** Every module a file names: static, type-only and side-effect imports, `export … from`, `import("…")` and `typeof import("…")`. */
function modulesNamed(fileName: string, code: string): string[] {
  const file = ts.createSourceFile(fileName, code, ts.ScriptTarget.Latest, true, fileName.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier !== undefined && ts.isStringLiteral(node.moduleSpecifier)) {
      found.push(node.moduleSpecifier.text);
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments[0] !== undefined && ts.isStringLiteralLike(node.arguments[0])) {
      found.push(node.arguments[0].text);
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
      found.push(node.argument.literal.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

const namesSentry = (fileName: string, code: string): boolean => modulesNamed(fileName, code).some((m) => m.startsWith("@sentry/"));

describe("Spec 13.1 AC14 / AC25 — only the two senders import Sentry", () => {
  it("the scan sees every form of import", () => {
    for (const sample of [
      'import { x } from "@sentry/core";',
      'import type { Event } from "@sentry/core";',
      'import "@sentry/core";',
      'export { x } from "@sentry/core/server";',
      'const m = await import("@sentry/core");',
      'type M = typeof import("@sentry/core");',
    ]) {
      expect(namesSentry("x.ts", sample), sample).toBe(true);
    }
    expect(namesSentry("x.ts", 'import { x } from "./sentry.js";\n// "@sentry/core"')).toBe(false);
  });

  it("no other source file under apps/api, packages/core or apps/web names a @sentry/ module", () => {
    const files = SCANNED.flatMap((dir) => sourceFiles(`${ROOT}${dir}`));
    expect(files.length).toBeGreaterThan(500);
    const offenders = files.map((path) => path.slice(ROOT.length)).filter((path) => !ALLOWED.has(path) && namesSentry(path, readFileSync(`${ROOT}${path}`, "utf8")));
    expect(offenders).toEqual([]);
  });

  it.each([...ALLOWED])("%s is one that does", (path) => {
    expect(namesSentry(path, readFileSync(`${ROOT}${path}`, "utf8"))).toBe(true);
  });
});
