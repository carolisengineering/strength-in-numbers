import { readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { filesUnder, importsOf, readSource, stripTsComments } from "../test/sourceScan";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLIENT = "observability/sentryClient.ts";

const sentryImports = (source: string) => importsOf(stripTsComments(source)).filter((i) => i.spec.startsWith("@sentry/"));

/** The SDK's values `sentryClient.ts` may use, and the types it may name. No `init`, no capture helper. */
const ALLOWED_VALUES = ["BrowserClient", "defaultStackParser", "makeFetchTransport"];
const ALLOWED_TYPES = ["BrowserClientOptions", "ErrorEvent", "Event", "EventHint", "ExhaustiveDataCollection"];
const FORBIDDEN_CALLS = ["setUser", "setContext", "setExtra", "setTags", "addBreadcrumb", "captureException", "captureMessage", "withScope"];

describe("Spec 13.1 AC25 — only sentryClient.ts imports Sentry, and only the client parts", () => {
  it("the scan sees every form of import", () => {
    for (const sample of [
      'import { BrowserClient } from "@sentry/browser";',
      'import type { Event } from "@sentry/browser";',
      'import "@sentry/browser";',
      'export { x } from "@sentry/core";',
      'export * from "@sentry/core";',
      'const m = await import("@sentry/browser");',
    ]) {
      expect(sentryImports(sample), sample).toHaveLength(1);
    }
    expect(sentryImports('// import { x } from "@sentry/browser";\nconst s = "a";')).toHaveLength(0);
  });

  it("no file under src but observability/sentryClient.ts names a @sentry/ module", () => {
    const offenders = filesUnder(SRC, /\.tsx?$/)
      .filter((path) => !/\.test\.tsx?$/.test(path))
      .map((path) => relative(SRC, path).split("\\").join("/"))
      .filter((path) => path !== CLIENT && sentryImports(readFileSync(join(SRC, path), "utf8")).length > 0);
    expect(offenders).toEqual([]);
  });

  it("sentryClient.ts imports only the client, the stack parser, the fetch transport and types", () => {
    const imports = sentryImports(readSource(import.meta.url, "./sentryClient.ts"));
    expect(imports.length).toBeGreaterThan(0);
    for (const statement of imports) {
      expect(statement.spec).toBe("@sentry/browser");
      for (const name of statement.names) expect([...ALLOWED_VALUES, ...ALLOWED_TYPES], name).toContain(name);
      if (!statement.typeOnly) expect(statement.names.length).toBeGreaterThan(0);
    }
  });

  it("sentryClient.ts calls no identity, context, breadcrumb or capture helper, and no init but its own client's", () => {
    const code = stripTsComments(readSource(import.meta.url, "./sentryClient.ts"));
    for (const name of FORBIDDEN_CALLS) expect(new RegExp(`\\b${name}\\s*\\(`).test(code), name).toBe(false);
    expect(/(?<![\w.])init\s*\(|\bSentry\s*\.\s*init\b|(?<!\bclient)\.init\s*\(/.test(code)).toBe(false);
    expect(/\bclient\.init\s*\(/.test(code)).toBe(true);
  });
});

describe("Spec 13.1 AC26 — the seam stays DOM-free", () => {
  it.each(["./reportError.ts", "./describeError.ts", "./sentryEvent.ts"])("%s names neither window nor document", (file) => {
    const code = stripTsComments(readSource(import.meta.url, file));
    expect(/\b(?:window|document)\b/.test(code)).toBe(false);
  });

  it.each(["./reportError.ts", "./describeError.ts"])("%s imports nothing from @sentry/", (file) => {
    expect(sentryImports(readSource(import.meta.url, file))).toEqual([]);
  });
});
