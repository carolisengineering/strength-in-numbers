import { createHash } from "node:crypto";
import { posix } from "node:path";
import ts from "typescript";

/**
 * Spec 21.0 §6.6, AC18–AC21 — the query audit's machinery. Every SQL statement in `apps/api/src` is found in
 * the TypeScript syntax tree (never by grep), given a stable key and a fingerprint of its text, and checked
 * against `docs/security/query-audit.md`. A statement added, removed or edited without the audit changing fails
 * the unit job; `pnpm --filter @sin/api run audit:queries --write` rewrites the fingerprints, keeps every
 * classification and marks the changed rows `needs review`, which also fails until a person sets the category.
 *
 * What counts as a statement:
 * - a tagged template whose tag is `$queryRaw` / `$executeRaw` on any client (a transaction, an aliased or a
 *   destructured one): a **query**;
 * - a `$queryRaw(…)` / `$executeRaw(…)` call (its argument is a `Prisma.sql` value): a **query**;
 * - a `Prisma.sql` template that isn't inside another statement: a **fragment**, listed with its callers;
 * - a `Prisma.raw(…)` call: a **fragment** too, and, like `$queryRawUnsafe` / `$executeRawUnsafe`, allowed only
 *   where `UNSAFE_ALLOWLIST` gives a reason.
 *
 * A template nested inside a statement (a `Prisma.sql` in a `${…}`) is part of that statement's text.
 *
 * This file reads the source. The audit document (parse, reconcile, write, check, `TIES`) is `query-audit-doc.ts`, and
 * the category sanity rules are `query-sanity.ts`.
 */

export interface Source {
  /** Path relative to `apps/api`, e.g. `src/repositories/routine.prisma.ts`. */
  file: string;
  text: string;
}

export interface Extracted {
  key: string;
  file: string;
  fn: string;
  ordinal: number;
  kind: "query" | "fragment";
  /** The statement with whitespace collapsed; `${…}` spans keep their source. */
  text: string;
  fingerprint: string;
  /** Fragments only: the keys of the statements that use it. */
  callers: string[];
  /** Unsafe calls in this statement (`Prisma.raw`, `$queryRawUnsafe`, `$executeRawUnsafe`). */
  unsafe: string[];
  /** Fragments only: the name callers refer to it by (its variable, else its function). */
  label?: string;
  /**
   * Named fragments only (minors 743, 773): every `file#name` it is known by, its own `file#label` first, then aliases,
   * aliases of aliases and renamed imports. A name counts only in its own file.
   */
  knownAs?: string[];
}

export type Category =
  | "user-filtered"
  | "anchored"
  | "shared on purpose"
  | "cross-user maintenance"
  | "fragment"
  | "uncategorized";

/** The five categories a classified row may have (§6.6). */
export const CATEGORIES: ReadonlySet<string> = new Set(["user-filtered", "anchored", "shared on purpose", "cross-user maintenance", "fragment"]);

export interface AuditRow {
  key: string;
  kind: "query" | "fragment";
  category: Category | string;
  status: "ok" | "needs review" | string;
  /** For `anchored`: the anchor's key. For fragments: `callers: …` (generated). Else `—`. */
  anchor: string;
  fingerprint: string;
  description: string;
}

/**
 * The unsafe raw-SQL call sites `apps/api/src` may have, keyed `<file>#<function>`, each with the reason its text
 * can't carry request input. Every one builds SQL from code constants (column lists, aliases, table names).
 */
export const UNSAFE_ALLOWLIST: Record<string, string> = {
  "src/db/rls.ts#setRls": "Table names come only from the constant RLS_LOCK_ORDER / RLS_TABLES, through quoteIdent; DDL cannot take bound parameters.",
  "src/repositories/exercise.prisma.ts#exerciseColumns":
    "Joins the constant EXERCISE_DB_COLUMNS list, optionally prefixed by the table alias, whose type is the literal `\"e\"`.",
  "src/repositories/planned-sets.ts#plannedSetsJson":
    "Table and column are literal-union parameters; the parent reference is a column literal at both call sites.",
  "src/repositories/section-timer-columns.ts#timedFieldsJson": "The section alias is the literal type `\"s\"`; the rest is constant text.",
  "src/repositories/section-timer-columns.ts#roundTimesJson": "The section reference is the literal type `\"s.id\" | '\"workout_section\".id'`; the rest is constant text.",
  "src/repositories/workout-section.prisma.ts#SECTION_COLUMNS": "A constant column list plus roundTimesJson of a column literal.",
  "src/repositories/workout.prisma.ts#workoutSectionsJson": "The parent reference is the literal type `\"w.id\" | '\"workout\".id'`; the rest is constant text.",
  "src/repositories/workout.prisma.ts#routineIsOneOffSql": "The workout alias is the literal union `w` | `\"workout\"`.",
  "src/seed/catalog.ts#upsertReference": "The table name is the literal union `muscle_group` | `equipment`; every value stays a bound parameter.",
};

export const QUERY_TAGS = new Set(["$queryRaw", "$executeRaw"]);
export const UNSAFE_CALLS = new Set(["$queryRawUnsafe", "$executeRawUnsafe"]);
export const WRITE_COMMAND = "pnpm --filter @sin/api run audit:queries --write";

const collapse = (s: string) => s.replace(/\s+/g, " ").trim();

/** `x.$queryRaw`, a destructured `$queryRaw`, … → `$queryRaw`. */
export function calleeName(expr: ts.Expression): string | undefined {
  if (ts.isPropertyAccessExpression(expr)) return expr.name.text;
  if (ts.isIdentifier(expr)) return expr.text;
  return undefined;
}

export const isPrismaMember = (expr: ts.Expression, member: string) =>
  ts.isPropertyAccessExpression(expr) && expr.name.text === member && ts.isIdentifier(expr.expression) && expr.expression.text === "Prisma";

/** Prisma's model-delegate operations: `prisma.user.findUnique(…)` runs SQL too (final review #3). */
export const MODEL_OPS = new Set([
  "findUnique", "findUniqueOrThrow", "findFirst", "findFirstOrThrow", "findMany", "create", "createMany",
  "createManyAndReturn", "update", "updateMany", "upsert", "delete", "deleteMany", "count", "aggregate", "groupBy",
]);

/** The Prisma client's model delegates (`prisma/schema.prisma`'s models, camel-cased); a test keeps the list in sync. */
export const MODEL_DELEGATES = new Set(["user", "exercise", "muscleGroup", "equipment", "workout", "workoutExercise", "routine", "routineItem", "routineItemSet", "workoutPlannedSet", "setEntry", "personalRecord", "routineSection", "workoutSection", "workoutSectionRound", "hevyExercisePair", "hevySectionRule", "hevyLink", "hevyAccount"]);

/** `<client>.<model>.<op>(…)` on a model delegate (`prisma.user.update`, `tx.workout.findMany`). */
export function isModelCall(node: ts.CallExpression): boolean {
  const callee = node.expression;
  if (!ts.isPropertyAccessExpression(callee) || !MODEL_OPS.has(callee.name.text)) return false;
  const model = callee.expression;
  return ts.isPropertyAccessExpression(model) && MODEL_DELEGATES.has(model.name.text);
}

/** A template's text with each `${…}` kept as its source. */
function templateText(t: ts.TemplateLiteral, sf: ts.SourceFile): string {
  if (ts.isNoSubstitutionTemplateLiteral(t)) return collapse(t.rawText ?? t.text);
  let out = t.head.rawText ?? t.head.text;
  for (const span of t.templateSpans) {
    out += "${" + span.expression.getText(sf) + "}" + (span.literal.rawText ?? span.literal.text);
  }
  return collapse(out);
}

function argText(arg: ts.Expression | undefined, sf: ts.SourceFile): string {
  if (!arg) return "";
  if (ts.isTaggedTemplateExpression(arg) && isPrismaMember(arg.tag, "sql")) return templateText(arg.template, sf);
  if (ts.isTemplateLiteral(arg)) return templateText(arg, sf);
  if (ts.isStringLiteral(arg)) return collapse(arg.text);
  return "${" + collapse(arg.getText(sf)) + "}";
}

const isTopLevel = (d: ts.VariableDeclaration) =>
  !!d.parent.parent && ts.isVariableStatement(d.parent.parent) && ts.isSourceFile(d.parent.parent.parent);

/** The name a statement is filed under: its innermost named function, method or module-level declaration. */
function enclosingName(node: ts.Node): string {
  for (let n: ts.Node | undefined = node.parent; n; n = n.parent) {
    if ((ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n)) && n.name) return n.name.getText();
    if (ts.isArrowFunction(n) || ts.isFunctionExpression(n)) {
      const p = n.parent;
      // A module-level `const f = () => …` names the statement; a local arrow (`const write = () => …`) files it
      // under the function it sits in, so the key stays stable and a local fragment finds its caller.
      if (ts.isVariableDeclaration(p) && ts.isIdentifier(p.name) && isTopLevel(p)) return p.name.text;
      if (ts.isPropertyAssignment(p)) return p.name.getText();
    }
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && isTopLevel(n)) return n.name.text;
  }
  return "<module>";
}

/**
 * A fragment's name for finding its callers: the variable it is assigned to (through any `.map(…)`-style callback
 * it is built in: `const values = items.map((it) => Prisma.sql\`…\`)`), else its function.
 */
function fragmentName(node: ts.Node): { name: string; local: boolean } {
  for (let n: ts.Node | undefined = node.parent; n; n = n.parent) {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name)) return { name: n.name.text, local: !isTopLevel(n) };
    if (ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n)) break;
    // A callback passed to a call (`.map`, `.flatMap`) is walked through; an arrow assigned to a variable reaches it next.
    if ((ts.isArrowFunction(n) || ts.isFunctionExpression(n)) && !ts.isCallExpression(n.parent) && !ts.isVariableDeclaration(n.parent)) break;
  }
  return { name: enclosingName(node), local: false };
}

/** Unsafe calls anywhere under `node`. */
function unsafeIn(node: ts.Node): string[] {
  const found: string[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isCallExpression(n)) {
      const name = calleeName(n.expression);
      if (name && UNSAFE_CALLS.has(name)) found.push(name);
      if (isPrismaMember(n.expression, "raw")) found.push("Prisma.raw");
    }
    ts.forEachChild(n, visit);
  };
  visit(node);
  return found;
}

interface Pending extends Omit<Extracted, "key" | "ordinal" | "fingerprint" | "callers"> {
  name: { name: string; local: boolean } | null;
  pos: number;
  fileIndex: number;
}

export function extractStatements(sources: readonly Source[]): Extracted[] {
  const pending: Pending[] = [];
  const parsed = sources.map(({ file, text }) => ({ file, sf: ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS) }));
  const covered: { file: string; pos: number; end: number }[] = [];

  parsed.forEach(({ file, sf }, fileIndex) => {
    const visit = (node: ts.Node): void => {
      let found: { kind: "query" | "fragment"; text: string } | null = null;
      if (ts.isTaggedTemplateExpression(node)) {
        const name = calleeName(node.tag);
        if (name && QUERY_TAGS.has(name) && !isPrismaMember(node.tag, "sql")) found = { kind: "query", text: templateText(node.template, sf) };
        else if (isPrismaMember(node.tag, "sql")) found = { kind: "fragment", text: templateText(node.template, sf) };
      } else if (ts.isCallExpression(node)) {
        const name = calleeName(node.expression);
        if (name && (QUERY_TAGS.has(name) || UNSAFE_CALLS.has(name))) {
          found = { kind: "query", text: node.arguments.map((a) => argText(a, sf)).join(", ") };
        } else if (isPrismaMember(node.expression, "raw")) {
          found = { kind: "fragment", text: argText(node.arguments[0], sf) };
        } else if (isModelCall(node)) {
          found = { kind: "query", text: collapse(node.getText(sf)) };
        }
      }
      if (found) {
        pending.push({
          file,
          fn: enclosingName(node),
          kind: found.kind,
          text: found.text,
          unsafe: unsafeIn(node),
          name: found.kind === "fragment" ? fragmentName(node) : null,
          pos: node.getStart(sf),
          fileIndex,
        });
        covered.push({ file, pos: node.getStart(sf), end: node.getEnd() });
        return; // A template nested inside a statement is part of its text.
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  });

  // Minor 399: a module-level `export const ownedSectionRound: Owned = ownedWorkoutSection` is a second name for the
  // same fragment. `keysOf(file, target)` is the target's key and every alias of it (aliases of aliases included), so
  // a caller of the alias is listed under the target's row; the alias gets no row of its own. Minor 736: the map is
  // keyed `file#name` → `file#name`. `const X = Y` registers only when `Y` is a top-level declaration of the same file
  // or a named import from a relative path, so a same-named const in another file is not taken for the fragment. A
  // named import is itself a second name (`import { ownedA as base }`). Minor 773: a name is credited only in its own
  // file (`keysOf` returns `file#name` keys and `namesIn` reads them per file), so `base` in one file never makes an
  // unrelated `${base}` in another a caller. Minor 796: a relative namespace import, default import or `export * as`
  // can't be followed, so it throws rather than credit no caller (type-only and package imports name no fragment).
  // Minor 799: an `export *` hands the barrel only what its source exports (an `export` declaration or a local
  // `export { … }` list, whose `a as b` is itself a second name). Minor 1201: never a default, as in JavaScript, and a
  // default reached by name (`import { default as x }`, `export { default } from`) throws like a default import. Minor
  // 1200: a `.json` import is skipped, since JSON holds no fragment; one from a file the audit doesn't read (`UNREAD`) throws. Minor 1199: a relative
  // `import()` throws too, below, in a file that has a statement. Limits: an `import()` whose path isn't a string literal
  // isn't seen, nor one in a file with no statement of its own: a barrel, or a file whose only SQL is a call of a
  // fragment function it gets no other way. Nor is `import x = require("./x.js")`.
  const aliasTarget = new Map<string, string>();
  // Minor 778: what each file declares at top level, the keys its own `export … from` registered, and its `export *`s.
  const topLevelOf = new Map<string, Set<string>>();
  const exportedOf = new Map<string, Set<string>>();
  const reexported = new Set<string>();
  const starExports: { file: string; from: string }[] = [];
  const cantFollow = (file: string, node: ts.Node, sf: ts.SourceFile) =>
    new Error(`query audit: ${file}: can't follow \`${node.getText(sf)}\` (minor 796); import the names it uses`);
  const namesDefault = (el: ts.ImportSpecifier | ts.ExportSpecifier) => !el.isTypeOnly && (el.propertyName ?? el.name).text === "default";
  for (const { file, sf } of parsed) {
    const topLevel = new Set<string>();
    topLevelOf.set(file, topLevel);
    const exported = new Set<string>();
    exportedOf.set(file, exported);
    // By name: `export default function scope` exports no `scope` (minor 1201).
    const isExported = (statement: ts.Statement) => {
      const kinds = ts.canHaveModifiers(statement) ? (ts.getModifiers(statement) ?? []).map((m) => m.kind) : [];
      return kinds.includes(ts.SyntaxKind.ExportKeyword) && !kinds.includes(ts.SyntaxKind.DefaultKeyword);
    };
    const imported = new Map<string, string>();
    for (const statement of sf.statements) {
      if (ts.isVariableStatement(statement)) {
        for (const d of statement.declarationList.declarations) {
          if (!ts.isIdentifier(d.name)) continue;
          topLevel.add(d.name.text);
          if (isExported(statement)) exported.add(d.name.text);
        }
      } else if (ts.isFunctionDeclaration(statement) && statement.name) {
        topLevel.add(statement.name.text);
        if (isExported(statement)) exported.add(statement.name.text);
      } else if (ts.isExportDeclaration(statement) && !statement.moduleSpecifier && !statement.isTypeOnly && statement.exportClause && ts.isNamedExports(statement.exportClause)) {
        // Minor 799: a local `export { a, b as c }` exports `a` and `c`; `c` is a second name for `a`.
        for (const el of statement.exportClause.elements) {
          if (el.isTypeOnly) continue;
          exported.add(el.name.text);
          if (el.propertyName) aliasTarget.set(`${file}#${el.name.text}`, `${file}#${el.propertyName.text}`);
        }
      } else if (ts.isImportDeclaration(statement) && isFollowed(statement.moduleSpecifier)) {
        const clause = statement.importClause;
        if (clause && !clause.isTypeOnly && (clause.name || (clause.namedBindings && ts.isNamespaceImport(clause.namedBindings)))) throw cantFollow(file, statement, sf);
        const from = moduleFile(file, statement.moduleSpecifier.text);
        const unread = UNREAD.test(statement.moduleSpecifier.text);
        const named = clause?.namedBindings;
        if (named && ts.isNamedImports(named)) {
          if (!clause.isTypeOnly && named.elements.some((el) => namesDefault(el) || (unread && !el.isTypeOnly))) throw cantFollow(file, statement, sf);
          for (const el of named.elements) imported.set(el.name.text, `${from}#${(el.propertyName ?? el.name).text}`);
        }
      } else if (ts.isExportDeclaration(statement) && statement.moduleSpecifier && isFollowed(statement.moduleSpecifier)) {
        // Minor 778: `export { a as b } from "./x.js"` names `b` here for `a` there; `export * from "./x.js"` every name x has.
        if (!statement.isTypeOnly && statement.exportClause && ts.isNamespaceExport(statement.exportClause)) throw cantFollow(file, statement, sf);
        if (!statement.isTypeOnly && UNREAD.test(statement.moduleSpecifier.text)) throw cantFollow(file, statement, sf);
        const from = moduleFile(file, statement.moduleSpecifier.text);
        if (!statement.exportClause) starExports.push({ file, from });
        else if (ts.isNamedExports(statement.exportClause)) {
          if (!statement.isTypeOnly && statement.exportClause.elements.some(namesDefault)) throw cantFollow(file, statement, sf);
          for (const el of statement.exportClause.elements) {
            aliasTarget.set(`${file}#${el.name.text}`, `${from}#${(el.propertyName ?? el.name).text}`);
            reexported.add(`${file}#${el.name.text}`);
          }
        }
      }
    }
    for (const [local, target] of imported) aliasTarget.set(`${file}#${local}`, target);
    for (const statement of sf.statements) {
      if (!ts.isVariableStatement(statement)) continue;
      for (const d of statement.declarationList.declarations) {
        if (!ts.isIdentifier(d.name) || !d.initializer || !ts.isIdentifier(d.initializer)) continue;
        const to = d.initializer.text;
        const target = imported.get(to) ?? (topLevel.has(to) ? `${file}#${to}` : undefined);
        if (target !== undefined) aliasTarget.set(`${file}#${d.name.text}`, target);
      }
    }
  }
  // An `export *` gives the barrel each name its source exports or itself re-exports, unless the barrel already has that
  // name; repeated until nothing changes, so a chain of barrels resolves and two that `export *` each other stop. A name
  // moves at least one hop per pass, so more passes than `export *`s (plus the pass that finds nothing) means the loop
  // can't settle: it throws rather than hang the test worker (minor 797).
  for (let grew = true, passes = 0; grew; ) {
    grew = false;
    if (++passes > starExports.length + 1) throw new Error("query audit: export * resolution didn't settle (minor 797)");
    for (const { file, from } of starExports) {
      const names = new Set([...(exportedOf.get(from) ?? [])]);
      for (const key of reexported) if (key.slice(0, key.lastIndexOf("#")) === from) names.add(key.slice(key.lastIndexOf("#") + 1));
      for (const name of names) {
        if (name === "default") continue; // minor 1201
        const key = `${file}#${name}`;
        if (aliasTarget.has(key) || topLevelOf.get(file)?.has(name)) continue;
        aliasTarget.set(key, `${from}#${name}`);
        reexported.add(key);
        grew = true;
      }
    }
  }
  const keysOf = (file: string, target: string): string[] => {
    const keys = [`${file}#${target}`];
    for (let grew = true; grew; ) {
      grew = false;
      for (const [alias, to] of aliasTarget) {
        if (keys.includes(to) && !keys.includes(alias)) {
          keys.push(alias);
          grew = true;
        }
      }
    }
    return keys;
  };

  // Second pass: a call of a fragment-building function (`plannedSetsJson(…)`) outside every statement composes SQL
  // that would otherwise reach a query only as a name; it is a fragment row of its own, so its arguments are
  // fingerprinted (final review #2: decorrelating `WE_PLANNED_SETS` must fail the check).
  const builders = new Set(pending.filter((p) => p.name && !p.name.local).flatMap((p) => keysOf(p.file, p.name!.name)));
  const inside = (file: string, pos: number) => covered.some((c) => c.file === file && pos >= c.pos && pos < c.end);
  parsed.forEach(({ file, sf }, fileIndex) => {
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && builders.has(`${file}#${node.expression.text}`) && !inside(file, node.getStart(sf))) {
        pending.push({
          file,
          fn: enclosingName(node),
          kind: "fragment",
          text: "${" + collapse(node.getText(sf)) + "}",
          unsafe: [],
          name: fragmentName(node),
          pos: node.getStart(sf),
          fileIndex,
        });
        return;
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  });
  // Minor 1199: after the second pass, so a file whose only statement is a fragment-builder call counts.
  parsed.forEach(({ file, sf }, fileIndex) => {
    if (!pending.some((p) => p.fileIndex === fileIndex)) return;
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments[0] && isFollowed(node.arguments[0])) {
        throw cantFollow(file, node, sf);
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  });
  pending.sort((a, b) => a.fileIndex - b.fileIndex || a.pos - b.pos);

  const ordinals = new Map<string, number>();
  const rows: Extracted[] = pending.map((p) => {
    const at = `${p.file}#${p.fn}`;
    const ordinal = (ordinals.get(at) ?? 0) + 1;
    ordinals.set(at, ordinal);
    return {
      file: p.file,
      fn: p.fn,
      kind: p.kind,
      text: p.text,
      unsafe: p.unsafe,
      key: `${at}#${ordinal}`,
      ordinal,
      fingerprint: fingerprint(p.text),
      callers: [],
      ...(p.name ? { label: p.name.name } : {}),
    };
  });
  // Fragment callers: every other statement whose text names the fragment by a name its own file knows it by (a local
  // one only within its function).
  pending.forEach((p, i) => {
    if (!p.name) return;
    const keys = p.name.local ? [`${p.file}#${p.name.name}`] : keysOf(p.file, p.name.name);
    if (!p.name.local) rows[i]!.knownAs = keys;
    rows[i]!.callers = rows
      .filter((r, j) => j !== i && namesIn(r.file, keys).some((name) => nameRe(name).test(r.text)) && (!p.name!.local || (r.file === p.file && r.fn === p.fn)))
      .map((r) => r.key);
  });
  return rows;
}

/** Files the audit doesn't read (it reads `.ts`), so a name taken from one can't be followed. */
const UNREAD = /\.(?:[cm][jt]s|[jt]sx)$/;

/** A relative specifier that could name a fragment: any but a `.json` file (minor 1200). */
function isFollowed(specifier: ts.Expression): specifier is ts.StringLiteralLike {
  return ts.isStringLiteralLike(specifier) && specifier.text.startsWith(".") && !specifier.text.endsWith(".json");
}

/**
 * Minor 778: the file a relative specifier names: `./x.js` is `x.ts`, and a specifier with no extension gets `.ts`.
 * Limits: a directory import (`./dir` for `./dir/index.ts`) isn't followed; `src` uses none (NodeNext, explicit `.js`).
 */
function moduleFile(file: string, specifier: string): string {
  const path = posix.join(posix.dirname(file), specifier);
  if (path.endsWith(".js")) return path.replace(/\.js$/, ".ts");
  return path.endsWith(".ts") ? path : `${path}.ts`;
}

/** Minor 773: the bare names of `keys` (`file#name`) that belong to `file`. */
export function namesIn(file: string, keys: readonly string[]): string[] {
  return keys.filter((k) => k.slice(0, k.lastIndexOf("#")) === file).map((k) => k.slice(k.lastIndexOf("#") + 1));
}

/** A name as a whole identifier (`$` counts as a word character). */
export function nameRe(name: string): RegExp {
  return new RegExp(`(?<![\\w$])${name.replace(/[$]/g, "\\$")}(?![\\w$])`);
}

/**
 * The statement's text with whitespace collapsed, every `${…}` kept as its source (Spec 21.0 §12 "as built", code
 * review #2): which id a predicate binds (`${actingUserId}` against `${body.userId}`) and which fragment is spliced
 * in (`${ownedSet(…)}` against `${Prisma.empty}`) are exactly the edits the audit exists to catch. Renaming a bound
 * variable re-flags the row; that friction is the review.
 */
export function fingerprint(text: string): string {
  return createHash("sha256").update(collapse(text)).digest("hex").slice(0, 12);
}
