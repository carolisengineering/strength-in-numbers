// apps/api/test/unit/http-tests-on-app-login.test.ts
import { readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * Spec 21.1 AC30 — every HTTP-level integration test builds its app on `sin_app`, so a statement the restricted login
 * cannot run fails in CI, not at the staging switch. Fixtures, truncation and assertions on stored rows stay on the
 * superuser. A new test that calls `buildApp` / `buildTestApp` with `db.prisma` fails here.
 */

const DIR = fileURLToPath(new URL("../integration", import.meta.url));

/** `path relative to test/integration` → why this file may build its app another way. Empty at this commit. */
const ALLOWED: Record<string, string> = {};

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = `${dir}/${name}`;
    if (statSync(path).isDirectory()) return files(path);
    return name.endsWith(".ts") ? [path] : [];
  });
}

interface CallSite {
  file: string;
  line: number;
  text: string;
}

/** The app-building calls in one file's source. */
function callsIn(file: string, source: string): CallSite[] {
  const out: CallSite[] = [];
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && /^(buildApp|buildTestApp|makeCrossUserApp|makeAccountApp|makeIntegrationApp)$/.test(node.expression.text)) {
      out.push({ file, line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1, text: node.getText(sf) });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

function appCalls(): CallSite[] {
  return files(DIR).flatMap((file) => callsIn(file.slice(DIR.length + 1), readFileSync(file, "utf8")));
}

/** The `*Repository` properties of a call's object argument, with what each is set to (a shorthand's value is its name). */
function repositoryProperties(callText: string): { name: string; value: string }[] {
  const sf = ts.createSourceFile("call.ts", callText, ts.ScriptTarget.Latest, true);
  const out: { name: string; value: string }[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isPropertyAssignment(node) && /Repository$/.test(node.name.getText(sf))) out.push({ name: node.name.getText(sf), value: node.initializer.getText(sf) });
    if (ts.isShorthandPropertyAssignment(node) && /Repository$/.test(node.name.getText(sf))) out.push({ name: node.name.getText(sf), value: node.name.getText(sf) });
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

const isHelperCall = (text: string) => /^(makeCrossUserApp|makeAccountApp|makeIntegrationApp)\(/.test(text);

/** The calls that hand the app the superuser client, or name neither `db.app` nor a helper that does. */
function superuserOrUnnamed(calls: CallSite[]): string[] {
  return calls
    .filter((c) => !(c.file in ALLOWED))
    .filter((c) => c.text.includes(".prisma") || !(isHelperCall(c.text) || /\.app\b/.test(c.text)))
    .map((c) => `${c.file}:${c.line}`);
}

describe("Spec 21.1 AC30 — every HTTP-level integration test builds its app on sin_app", () => {
  const calls = appCalls();

  it("finds them (a broken scan cannot pass silently)", () => {
    expect(calls.length).toBeGreaterThanOrEqual(20);
  });

  it("no call hands the app the superuser client, and each names db.app (or a helper that does)", () => {
    const bad = superuserOrUnnamed(calls);
    expect(bad).toEqual([]);
  });

  it("refactor 10b — a makeIntegrationApp call is found and passes on the handle, but fails on db.prisma", () => {
    const good = callsIn("fixture.ts", "const app = await makeIntegrationApp(db, { verifier, rateLimits: GENEROUS_LIMITS });");
    const bad = callsIn("fixture.ts", "const app = await makeIntegrationApp(db.prisma, { verifier, rateLimits: GENEROUS_LIMITS });");
    expect([good.length, bad.length]).toEqual([1, 1]);
    expect(superuserOrUnnamed(good)).toEqual([]);
    expect(superuserOrUnnamed(bad)).toEqual(["fixture.ts:1"]);
  });

  it("no repository in a call is built outside appRepositories, unless it is a fake (final review I2)", () => {
    const bad = calls
      .filter((c) => !(c.file in ALLOWED))
      .flatMap((c) => repositoryProperties(c.text).filter((p) => !/appRepositories\(|^(new\s+)?[Ff]ake/.test(p.value)).map((p) => `${c.file}:${c.line} ${p.name}`));
    expect(bad).toEqual([]);
  });

  it("the app helpers build on sin_app themselves", () => {
    for (const helper of ["cross-user/app.ts", "account-helpers.ts", "integration-app.ts"]) {
      const text = readFileSync(`${DIR}/${helper}`, "utf8");
      expect([helper, text.includes("appRepositories(db.app)")]).toEqual([helper, true]);
      expect([helper, /Repository\(db\.prisma/.test(text)]).toEqual([helper, false]);
    }
  });
});
