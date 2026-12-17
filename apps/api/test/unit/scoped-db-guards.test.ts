// apps/api/test/unit/scoped-db-guards.test.ts
import { readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { MODEL_DELEGATES } from "../../scripts/lib/query-extract.js";
import { API_ROOT as API, apiProgram, overlayPath, rel as relPath, srcFiles, srcProgram } from "./helpers/ts-program.js";

/**
 * Spec 21.1 AC14, AC16, AC20 — the static guards that keep "who is asking" on every statement:
 * - AC14: nothing in `src` runs a statement on a bare `PrismaClient`, outside the files `BARE_CLIENT_ALLOWED` lists
 *   with their reasons (minor 406 widened it from four folders' raw SQL to all of `src` and any member);
 * - AC16: `shared()` is called only for the shared reference reads (and the operator scripts' cross-user listings);
 * - AC20: the composition root hands every repository factory the scoped handle, never the bare client.
 * A type-aware scan (the TypeScript checker), so a renamed variable cannot hide a bare client.
 */

const lineOf = (sf: ts.SourceFile, node: ts.Node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;

function enclosingName(node: ts.Node): string {
  for (let p = node.parent; p; p = p.parent) {
    if ((ts.isFunctionDeclaration(p) || ts.isMethodDeclaration(p)) && p.name) return p.name.getText();
    if (ts.isPropertyAssignment(p) && (ts.isArrowFunction(p.initializer) || ts.isFunctionExpression(p.initializer))) return p.name.getText();
  }
  return "(module)";
}

/**
 * AC14 (minor 406): the files that may use a bare client, each with its reason. Anything else in `src` that touches a
 * `PrismaClient` beyond `$connect` / `$disconnect` / `$metrics` / `$on` (which run no statement) fails.
 */
export const BARE_CLIENT_ALLOWED: Readonly<Record<string, string>> = {
  "src/db.ts": "The readiness probe and the pool metrics: no user's data, run before any request.",
  "src/db/scoped.ts": "The per-user handle itself: it opens the transaction that carries the acting user's setting.",
  "src/db/rls.ts": "The db:rls kill switch, an operator command on the owner login.",
  "src/db/app-role.ts": "db:app-role, an operator command on the owner login that gives sin_app its login.",
  "src/db/login-check.ts":
    "The boot check that the API's login can't bypass row-level security (Spec 21.1 Phase C): it reads pg_roles and the row_security setting before listen, no user's data (minor 777 sees its `Pick<PrismaClient, \"$queryRaw\">` alias).",
  "src/seed/catalog.ts": "The catalog seed, a release step on the owner login; it writes only the shared catalog.",
};

const NO_STATEMENT = new Set(["$connect", "$disconnect", "$metrics", "$on"]);

/**
 * The scoped handle's own types: they run statements with the acting user's setting, so they are never "bare". Minor
 * 738: excused only when declared in `src/db/scoped.ts`, so a `type RawClient = PrismaClient` elsewhere is still bare.
 */
const SCOPED_TYPES = new Set(["ScopedClient", "UserScopedDb", "RawClient"]);
const SCOPED_FILE = /[\\/]src[\\/]db[\\/]scoped\.ts$/;
const PRISMA_CLIENT_FILE = /[\\/]\.?prisma[\\/]client[\\/]/;
const declaredIn = (sym: ts.Symbol | undefined, file: RegExp) => (sym?.getDeclarations() ?? []).some((d) => file.test(d.getSourceFile().fileName));
const UTILITY_NARROWS = new Set(["Pick", "Omit"]);
/** Where Prisma 6 declares `ITXClientDenyList` (`@prisma/client/runtime/library.d.ts`), what a transaction client lacks. */
const PRISMA_RUNTIME_FILE = /[\\/]@prisma[\\/]client[\\/]runtime[\\/]/;

/**
 * AC14: each property access on a bare client (any union member), as `file:line text`. A union member is bare when:
 * - (minor 567) it has `$transaction` plus at least one model delegate, so an intersection (`PrismaClient & {…}`) or an
 *   `$extends` client is one too, unless it is one of the scoped handle's types declared in `src/db/scoped.ts`
 *   (minor 738);
 * - (minor 741) it has a member typed as a Prisma model `*Delegate`, no `$transaction`, and isn't a transaction client,
 *   so `Pick<PrismaClient, "workout">` and an alias of it are bare.
 * A transaction client is `Prisma.TransactionClient`, or an `Omit` alias whose keys name Prisma's own `ITXClientDenyList`
 * (minor 800). An inline `Omit` is judged by what it narrows, whatever keys it drops: TypeScript doesn't keep the
 * `ITXClientDenyList` alias on the type, so the keys Prisma hands a bare client's `$transaction` callback look exactly
 * like a hand-written five-key list. That callback's parameter is bare too (its transaction carries no user setting).
 * A `Pick<X, …>` / `Omit<X, …>`, inline or behind a local alias (minor 777), is judged by `X`:
 * `Pick<Prisma.TransactionClient, "workout">` is the same type as `Pick<PrismaClient, "workout">` structurally, and only
 * the type it narrows tells them apart. A generic alias (`type Only<T, K> = Pick<T, K>`) is read through the arguments
 * it is given here (minor 801); an argument that wraps a parameter (`Pick<Partial<T>, K>`) is left to the structural
 * check. So a generic alias over `Omit` given Prisma's own list (`Without<PrismaClient, ITXClientDenyList>`) is flagged
 * though it is a transaction client: TypeScript has replaced the list's name with its strings by then, and a
 * hand-written list must stay flagged. Write `Prisma.TransactionClient` instead (minor 1202).
 */
export function bareClientUses(p: ts.Program, files: readonly string[]): string[] {
  const checker = p.getTypeChecker();
  const out: string[] = [];
  const isDelegateType = (t: ts.Type) =>
    (t.isUnion() ? t.types : [t]).some((m) => {
      const sym = m.aliasSymbol ?? m.getSymbol();
      return sym !== undefined && sym.getName().endsWith("Delegate") && declaredIn(sym, PRISMA_CLIENT_FILE);
    });
  // Minor 800: a type-argument node that names Prisma's own `ITXClientDenyList` (through an import's alias).
  const namesItxDenyList = (node: ts.TypeNode | undefined) => {
    if (node === undefined || !ts.isTypeReferenceNode(node)) return false;
    let sym = checker.getSymbolAtLocation(ts.isQualifiedName(node.typeName) ? node.typeName.right : node.typeName);
    if (sym !== undefined && sym.flags & ts.SymbolFlags.Alias) sym = checker.getAliasedSymbol(sym);
    return sym?.getName() === "ITXClientDenyList" && declaredIn(sym, PRISMA_RUNTIME_FILE);
  };
  /**
   * A `Pick` / `Omit` and its type arguments: written inline (`aliasSymbol` is the utility itself), or (minor 777) behind
   * a local alias whose declaration is one (`type TxWorkout = Pick<Prisma.TransactionClient, "workout">`). A generic
   * alias's parameters are replaced by the arguments it is given here (minor 801). `itxKeys` is true only for an alias
   * whose `Omit` keys name Prisma's `ITXClientDenyList` (minor 800).
   */
  const utilityOf = (x: ts.Type): { name: string; args: readonly ts.Type[]; itxKeys: boolean } | undefined => {
    const alias = x.aliasSymbol;
    if (alias === undefined) return undefined;
    if (UTILITY_NARROWS.has(alias.getName())) return { name: alias.getName(), args: x.aliasTypeArguments ?? [], itxKeys: false };
    const decl = alias.getDeclarations()?.find(ts.isTypeAliasDeclaration);
    if (decl === undefined || !ts.isTypeReferenceNode(decl.type) || !ts.isIdentifier(decl.type.typeName) || !UTILITY_NARROWS.has(decl.type.typeName.text)) return undefined;
    const params = (decl.typeParameters ?? []).map((t) => t.name.text);
    const nodes = decl.type.typeArguments ?? [];
    const paramIndex = (n: ts.TypeNode) => (ts.isTypeReferenceNode(n) && ts.isIdentifier(n.typeName) && n.typeArguments === undefined ? params.indexOf(n.typeName.text) : -1);
    const mentionsParam = (n: ts.Node): boolean =>
      (ts.isTypeReferenceNode(n) && ts.isIdentifier(n.typeName) && params.includes(n.typeName.text)) || ts.forEachChild(n, (c) => mentionsParam(c) || undefined) === true;
    const args: ts.Type[] = [];
    for (const n of nodes) {
      const i = paramIndex(n);
      const given = i >= 0 ? x.aliasTypeArguments?.[i] : undefined;
      if (given !== undefined) args.push(given);
      else if (i >= 0 || mentionsParam(n)) return undefined; // Note 6: a wrapped parameter is left to the structural check.
      else args.push(checker.getTypeFromTypeNode(n));
    }
    return { name: decl.type.typeName.text, args, itxKeys: decl.type.typeName.text === "Omit" && namesItxDenyList(nodes[1]) };
  };
  const isTransactionClient = (x: ts.Type) => {
    if (x.aliasSymbol?.getName() === "TransactionClient" && declaredIn(x.aliasSymbol, PRISMA_CLIENT_FILE)) return true;
    const utility = utilityOf(x);
    return utility?.name === "Omit" && utility.itxKeys;
  };
  const bareType = (x: ts.Type, depth = 0): boolean => {
    const name = (x.aliasSymbol ?? x.getSymbol())?.getName();
    if (name !== undefined && SCOPED_TYPES.has(name) && declaredIn(x.aliasSymbol ?? x.getSymbol(), SCOPED_FILE)) return false;
    if (isTransactionClient(x)) return false;
    const narrowed = utilityOf(x)?.args[0];
    if (narrowed !== undefined && depth < 4) return bareType(narrowed, depth + 1);
    const apparent = checker.getApparentType(x);
    const props = apparent.getProperties();
    if (apparent.getProperty("$transaction") !== undefined) return props.some((m) => MODEL_DELEGATES.has(m.getName()));
    return props.some((m) => MODEL_DELEGATES.has(m.getName()) && isDelegateType(checker.getTypeOfSymbol(m)));
  };
  for (const file of files) {
    const sf = p.getSourceFile(file)!;
    const bare = (receiver: ts.Node) => {
      const t = checker.getTypeAtLocation(receiver);
      return (t.isUnion() ? t.types : [t]).some((x) => bareType(x));
    };
    const flag = (node: ts.Node) => out.push(`${relPath(file)}:${lineOf(sf, node)} ${node.getText(sf).slice(0, 60)}`);
    const visit = (node: ts.Node) => {
      if (ts.isPropertyAccessExpression(node) && !NO_STATEMENT.has(node.name.text) && bare(node.expression)) flag(node);
      // `p["$transaction"]` and `const { $transaction: t } = p` reach the bare client too (code review #3).
      if (ts.isElementAccessExpression(node) && !(ts.isStringLiteralLike(node.argumentExpression) && NO_STATEMENT.has(node.argumentExpression.text)) && bare(node.expression)) flag(node);
      if (ts.isObjectBindingPattern(node) && bare(node)) {
        for (const el of node.elements) {
          const key = el.propertyName ?? el.name;
          if (!((ts.isIdentifier(key) || ts.isStringLiteralLike(key)) && NO_STATEMENT.has(key.text))) flag(el);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return out;
}

/** AC16's files: all of `src`, recursively, as AC14 reads it (minor 569; it used to be six folders' top level). */
const ac16Files = (): string[] => srcFiles();

/**
 * AC16: every `.<name>()` call outside the handle itself, as `file#enclosing function`. `overlay` adds in-memory files
 * (absolute path → text) to the scan, for the tests of the scan itself.
 */
function callSitesOf(name: "shared" | "crossUserMaintenance", overlay: Readonly<Record<string, string>> = {}): string[] {
  const out = new Set<string>();
  for (const file of [...ac16Files(), ...Object.keys(overlay)]) {
    const sf = ts.createSourceFile(file, overlay[file] ?? readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === name && node.arguments.length === 0) {
        out.add(`${relPath(file)}#${enclosingName(node)}`);
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return [...out].sort();
}

describe("Spec 21.1 AC14 / minor 406 — no statement on a bare PrismaClient anywhere in src", () => {
  const fixture = "src/repositories/x/fixture.ts";
  const usesIn = (source: string) => bareClientUses(apiProgram([], { [fixture]: source }), [overlayPath(fixture)]);
  const head = 'import { PrismaClient } from "@prisma/client";\n';

  it("all of src, recursively, uses a bare client only in the allowed files", () => {
    const files = srcFiles();
    expect(bareClientUses(srcProgram(), files).filter((u) => BARE_CLIENT_ALLOWED[u.slice(0, u.indexOf(":"))] === undefined)).toEqual([]);
  });

  it("every allowed file still uses a bare client (the map can't go stale)", () => {
    const files = srcFiles();
    const uses = bareClientUses(srcProgram(), files);
    for (const f of Object.keys(BARE_CLIENT_ALLOWED)) expect([f, uses.some((u) => u.startsWith(`${f}:`))]).toEqual([f, true]);
  });

  it("a model call on a bare client in a nested folder is flagged", () => {
    const uses = usesIn(`${head}export const f = (p: PrismaClient) => p.user.update({ where: { id: "1" }, data: {} });\n`);
    expect(uses).toHaveLength(1);
    expect(uses[0]).toMatch(/^src\/repositories\/x\/fixture\.ts:2 p\.user/);
  });

  it("$connect, $disconnect, $metrics and $on are not statements", () => {
    const uses = usesIn(
      `${head}export async function f(p: PrismaClient) {\n  await p.$connect();\n  await p.$disconnect();\n  void p.$metrics;\n  void p.$on;\n}\n`,
    );
    expect(uses).toEqual([]);
  });

  it("a bare client's member destructured or indexed is flagged too (code review #3)", () => {
    expect(usesIn(`${head}export const f = (p: PrismaClient) => {\n  const { $transaction: t } = p;\n  return t;\n};\n`)).toHaveLength(1);
    expect(usesIn(`${head}export const f = (p: PrismaClient) => p["$transaction"];\n`)).toHaveLength(1);
    expect(usesIn(`${head}export const f = async (p: PrismaClient) => {\n  const { $disconnect } = p;\n  await $disconnect();\n};\n`)).toEqual([]);
  });

  it("21.1 AC14 — minor 567: a bare client is known by its members, whatever its type is called", () => {
    const intersection = usesIn(`${head}declare const c: PrismaClient & { extra: 1 };\nexport const a = c.workout.findMany();\n`);
    expect(intersection).toHaveLength(1);
    expect(intersection[0]).toMatch(/^src\/repositories\/x\/fixture\.ts:3 c\.workout/);
    const extended = usesIn(`${head}const x = new PrismaClient().$extends({});\nexport const b = x.workout.findMany();\n`);
    expect(extended.some((u) => u.includes(":3 x.workout"))).toBe(true);
  });

  it("21.1 AC14 — minor 567: the scoped handle's own types are not bare clients", () => {
    const uses = usesIn(
      `import type { RawClient, ScopedClient, UserScopedDb } from "../../db/scoped.js";\nexport async function f(db: UserScopedDb, c: ScopedClient, r: RawClient) {\n  await db.as("u").$queryRaw\`SELECT 1\`;\n  await c.$transaction(async (tx) => tx.$queryRaw\`SELECT 1\`);\n  await r.$executeRaw\`SELECT 1\`;\n}\n`,
    );
    expect(uses).toEqual([]);
  });

  it("21.1 AC14 — minor 741: a bare client narrowed to one model is bare", () => {
    const inline = usesIn(`${head}export const f = (p: Pick<PrismaClient, "workout">) => p.workout.findMany();\n`);
    expect(inline).toHaveLength(1);
    expect(inline[0]).toMatch(/:2 p\.workout/);
    expect(usesIn(`${head}type W = Pick<PrismaClient, "workout">;\nexport const g = (w: W) => w.workout.findMany();\n`)).toHaveLength(1);
  });

  it("21.1 AC14 — minor 741: a transaction client, whole or narrowed, is not bare", () => {
    expect(
      usesIn(
        'import type { Prisma } from "@prisma/client";\nexport const f = (t: Prisma.TransactionClient, n: Pick<Prisma.TransactionClient, "workout">) => Promise.all([t.workout.findMany(), n.workout.findMany()]);\n',
      ),
    ).toEqual([]);
  });

  it("21.1 AC14 — minor 741 (final review), minor 800: an Omit written by hand is a narrowed bare client, whatever keys it drops", () => {
    const uses = usesIn(`${head}export const f = (p: Omit<PrismaClient, "$transaction">) => p.workout.findMany();\n`);
    expect(uses).toHaveLength(1);
    expect(uses[0]).toMatch(/:2 p\.workout/);
    // minor 800: a hand-written deny list is bare too.
    const handWritten = usesIn(`${head}export const g = (t: Omit<PrismaClient, "$connect" | "$disconnect" | "$on" | "$transaction" | "$extends">) => t.workout.findMany();\n`);
    expect(handWritten).toHaveLength(1);
    expect(handWritten[0]).toMatch(/:2 t\.workout/);
  });

  it("minor 777, minor 800: a named Pick of a transaction client is not bare; a named hand-written deny-list Omit is", () => {
    const uses = usesIn(
      `${head}import type { Prisma } from "@prisma/client";\ntype TxWorkout = Pick<Prisma.TransactionClient, "workout">;\ntype TxAll = Omit<PrismaClient, "$connect" | "$disconnect" | "$on" | "$transaction" | "$extends">;\nexport const f = (n: TxWorkout, t: TxAll) => Promise.all([n.workout.findMany(), t.workout.findMany()]);\n`,
    );
    expect(uses).toHaveLength(1);
    expect(uses[0]).toMatch(/t\.workout/);
  });

  it("minor 800: an Omit alias of Prisma's own ITXClientDenyList is a transaction client", () => {
    expect(
      usesIn(
        `${head}import type { ITXClientDenyList } from "@prisma/client/runtime/library";\ntype TxReal = Omit<PrismaClient, ITXClientDenyList>;\nexport const f = (t: TxReal) => t.workout.findMany();\n`,
      ),
    ).toEqual([]);
  });

  it("minor 800: a bare client's own $transaction callback parameter is bare", () => {
    const uses = usesIn(`${head}export const f = (p: PrismaClient) => p.$transaction(async (tx) => tx.workout.findMany());\n`);
    expect(uses).toHaveLength(2);
    expect(uses.some((u) => /p\.\$transaction/.test(u))).toBe(true);
    expect(uses.some((u) => /tx\.workout/.test(u))).toBe(true);
  });

  it("minor 801: a generic alias of a transaction client is judged by its arguments", () => {
    expect(
      usesIn(
        `${head}import type { Prisma } from "@prisma/client";\ntype Only<T, K extends keyof T> = Pick<T, K>;\nexport const f = (n: Only<Prisma.TransactionClient, "workout">) => n.workout.findMany();\n`,
      ),
    ).toEqual([]);
  });

  it("minor 777 (final review): a generic utility alias of a bare client is still bare", () => {
    expect(usesIn(`${head}type Only<T, K extends keyof T> = Pick<T, K>;\nexport const f = (p: Only<PrismaClient, "workout">) => p.workout.findMany();\n`)).toHaveLength(1);
    expect(usesIn(`${head}type Without<T, K extends keyof T> = Omit<T, K>;\nexport const f = (p: Without<PrismaClient, "$transaction">) => p.workout.findMany();\n`)).toHaveLength(1);
  });

  it("21.1 AC14 — minor 741: an object with a member named like a model is not a client", () => {
    expect(usesIn("declare const row: { user: { id: string }; workout: string };\nexport const a = [row.user.id, row.workout];\n")).toEqual([]);
  });

  it("21.1 AC14 — minor 738: a scoped type's name declared elsewhere doesn't excuse a bare client", () => {
    const uses = usesIn(`${head}type RawClient = PrismaClient;\ndeclare const r: RawClient;\nexport const a = r.workout.findMany();\n`);
    expect(uses).toHaveLength(1);
    expect(uses[0]).toMatch(/:4 r\.workout/);
  });

  it("a model call on a bare client's own transaction is flagged with the $transaction that opened it (Review Focus 5, minor 800)", () => {
    const uses = usesIn(`${head}export const f = (p: PrismaClient) => p.$transaction(async (tx) => tx.user.findUnique({ where: { id: "1" } }));\n`);
    // minor 800: the callback's `tx` is bare too (its transaction carries no user setting), so it is flagged beside `p.$transaction`.
    expect(uses).toHaveLength(2);
    expect(uses[0]).toContain("p.$transaction");
    expect(uses[1]).toContain("tx.user");
  });

  it("the scan sees a bare client where there is one (src/db.ts's readiness probe)", () => {
    expect(bareClientUses(apiProgram([`${API}src/db.ts`]), [`${API}src/db.ts`]).some((s) => s.includes("$queryRaw"))).toBe(true);
  });
});

describe("Spec 21.1 AC16 — minor 404: shared() is only for the shared reference reads", () => {
  it("21.1 AC16 — minor 569: the shared() scan reads all of src, subfolders included", () => {
    expect(ac16Files()).toEqual(srcFiles());
    const nested = overlayPath("src/repositories/nested/x.ts");
    const sites = callSitesOf("shared", { [nested]: "declare const db: { shared(): unknown };\nexport function peek() {\n  return db.shared();\n}\n" });
    expect(sites).toContain("src/repositories/nested/x.ts#peek");
  });

  it("shared()'s call sites are exactly the exercise reference reads", () => {
    expect(callSitesOf("shared")).toEqual([
      "src/repositories/exercise.prisma.ts#listEquipment",
      "src/repositories/exercise.prisma.ts#listMuscleGroups",
      "src/repositories/exercise.prisma.ts#validateReferences",
    ]);
  });

  it("the operator scripts' cross-user listings use crossUserMaintenance(), and nothing else does", () => {
    expect(callSitesOf("crossUserMaintenance")).toEqual(["src/account/purge.ts#runPurge", "src/records/rebuild.ts#rebuildRecords"]);
  });

  it("the audit classifies the reference reads shared on purpose, and the listings cross-user maintenance", () => {
    const audit = readFileSync(`${API}../../docs/security/query-audit.md`, "utf8");
    const category = (key: string) => new RegExp("\\| `" + key.replace(/[$#.]/g, "\\$&") + "` \\| \\w+ \\| ([^|]+) \\|").exec(audit)?.[1]?.trim();
    for (const k of [
      "src/repositories/exercise.prisma.ts#validateReferences#1",
      "src/repositories/exercise.prisma.ts#validateReferences#2",
      "src/repositories/exercise.prisma.ts#listMuscleGroups#1",
      "src/repositories/exercise.prisma.ts#listEquipment#1",
    ]) {
      expect([k, category(k)]).toEqual([k, "shared on purpose"]);
    }
    expect(category("src/records/rebuild.ts#rebuildRecords#1")).toBe("cross-user maintenance");
    expect(category("src/account/purge.ts#listEligible#1")).toBe("cross-user maintenance");
  });
});

describe("Spec 21.1 AC20 — server.ts wires every repository from createScopedDb", () => {
  const file = `${API}src/server.ts`;
  const sf = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  const scopedNames = new Set<string>();
  const bagCalls: string[] = [];
  const serverFactoryCalls: { name: string; firstArg: string }[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && node.initializer && ts.isCallExpression(node.initializer) && node.initializer.expression.getText(sf) === "createScopedDb") {
      scopedNames.add(node.name.getText(sf));
    }
    if (ts.isCallExpression(node) && node.expression.getText(sf) === "createRepositories") {
      bagCalls.push(node.arguments[0]?.getText(sf) ?? "");
    }
    if (ts.isCallExpression(node) && /^create\w+Repository$/.test(node.expression.getText(sf))) {
      serverFactoryCalls.push({ name: node.expression.getText(sf), firstArg: node.arguments[0]?.getText(sf) ?? "" });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);

  // Refactor PR 1: server.ts builds the repositories through createRepositories, so the factory calls are read there.
  const bagFile = `${API}src/repositories/index.ts`;
  const bagSf = ts.createSourceFile(bagFile, readFileSync(bagFile, "utf8"), ts.ScriptTarget.Latest, true);
  let bagParam = "";
  const factoryCalls: { name: string; firstArg: string }[] = [];
  const visitBag = (node: ts.Node) => {
    if (ts.isFunctionDeclaration(node) && node.name?.text === "createRepositories") {
      bagParam = node.parameters[0]?.name.getText(bagSf) ?? "";
    }
    if (ts.isCallExpression(node) && /^create\w+Repository$/.test(node.expression.getText(bagSf))) {
      factoryCalls.push({ name: node.expression.getText(bagSf), firstArg: node.arguments[0]?.getText(bagSf) ?? "" });
    }
    ts.forEachChild(node, visitBag);
  };
  visitBag(bagSf);

  it("every repository factory gets the handle createScopedDb returned", () => {
    expect(bagCalls.length).toBeGreaterThanOrEqual(1);
    expect(bagCalls.filter((arg) => !scopedNames.has(arg))).toEqual([]);
    // A factory called in server.ts beside the bag gets the scoped handle too.
    expect(serverFactoryCalls.filter((c) => !scopedNames.has(c.firstArg))).toEqual([]);
    expect(bagParam).not.toBe("");
    expect(factoryCalls.length).toBeGreaterThanOrEqual(8);
    expect(factoryCalls.filter((c) => c.firstArg !== bagParam)).toEqual([]);
  });

  it("the bare client reaches only the boot check, the RLS warning, the readiness probe, the pool metrics, the handle and the shutdown", () => {
    const uses: string[] = [];
    const find = (node: ts.Node) => {
      if (ts.isIdentifier(node) && node.text === "prisma" && !(ts.isVariableDeclaration(node.parent) && node.parent.name === node)) {
        let call: ts.Node = node;
        while (call.parent && !ts.isCallExpression(call)) call = call.parent;
        uses.push(ts.isCallExpression(call) ? call.expression.getText(sf) : node.parent.getText(sf));
      }
      ts.forEachChild(node, find);
    };
    find(sf);
    expect([...new Set(uses)].sort()).toEqual(["assertLoginCannotBypassRls", "checkDatabaseReady", "createGracefulShutdown", "createScopedDb", "warnIfRlsDisabled", "wirePoolMetrics"]);
  });
});
