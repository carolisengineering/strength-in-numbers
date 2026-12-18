import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

import { declarationOf, importBindings, parseSource } from "../test/tsScan";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..");

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx$/.test(name) && !/\.test\.tsx$/.test(name) ? [path] : [];
  });
}

/** The tree test's reader: a file's text, or `null` when there is none. */
const readOrNull = (absPath: string): string | null => (existsSync(absPath) && statSync(absPath).isFile() ? readFileSync(absPath, "utf8") : null);
/** The samples' reader: no file resolves. */
const readNothing = (): null => null;

/**
 * Minor 721: the components that build a Segmented's name from their `idPrefix` (checked below), so a fixed prefix
 * given to one of them is a fixed radio name.
 */
const NAME_FROM_PREFIX = ["TimerFields", "SetFields"];

const unwrap = (node: ts.Expression): ts.Expression =>
  ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node) ? unwrap(node.expression) : node;

/** A string literal or a template with no substitution (minors 721, 789), with `as const` and parentheses unwrapped. */
const isFixedString = (node: ts.Expression | undefined): boolean =>
  node !== undefined && (ts.isStringLiteral(unwrap(node)) || ts.isNoSubstitutionTemplateLiteral(unwrap(node)));

/** Whether a declaration is a `const` whose value is a fixed string. */
const isFixedConst = (declaration: ts.Node | undefined): boolean =>
  declaration !== undefined &&
  ts.isVariableDeclaration(declaration) &&
  (declaration.parent.flags & ts.NodeFlags.Const) !== 0 &&
  isFixedString(declaration.initializer);

/**
 * Minor 1248: whether the top-level `const` the module `spec` (relative to `fileName`) exports as `exported` is a fixed
 * string: an `export const`, or a top-level `const` named in a local `export { … }` list, renamed or not (final review).
 * The module is read as `<spec>.ts`, `.tsx`, `/index.ts`, then `/index.tsx`; one that resolves to no file, or holds no
 * such `const`, is not fixed.
 */
function importedIsFixed(fileName: string, spec: string, exported: string, read: (absPath: string) => string | null): boolean {
  if (!spec.startsWith(".")) return false;
  const base = resolve(dirname(fileName), spec);
  for (const candidate of [`${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")]) {
    const text = read(candidate);
    if (text === null) continue;
    const module = parseSource(candidate, text);
    const fixedConstNamed = (name: string, exportedOnly: boolean): boolean =>
      module.statements.some(
        (statement) =>
          ts.isVariableStatement(statement) &&
          (!exportedOnly || (ts.getCombinedModifierFlags(statement.declarationList.declarations[0]!) & ts.ModifierFlags.Export) !== 0) &&
          statement.declarationList.declarations.some((d) => ts.isIdentifier(d.name) && d.name.text === name && isFixedConst(d)),
      );
    if (fixedConstNamed(exported, true)) return true;
    return module.statements.some(
      (statement) =>
        ts.isExportDeclaration(statement) &&
        statement.moduleSpecifier === undefined &&
        !statement.isTypeOnly &&
        statement.exportClause !== undefined &&
        ts.isNamedExports(statement.exportClause) &&
        statement.exportClause.elements.some((e) => e.name.text === exported && fixedConstNamed((e.propertyName ?? e.name).text, false)),
    );
  }
  return false;
}

/**
 * An attribute's value is fixed when it is a string, a braced string or template with no substitution, a braced name
 * whose declaration in scope is a fixed `const` (minor 789; minor 1248: the one in scope, not any in the file), or a
 * name imported from a relative module whose exported `const` of that name is fixed (minor 1248).
 */
function isFixedValue(
  initializer: ts.JsxAttributeValue | undefined,
  file: ts.SourceFile,
  fileName: string,
  read: (absPath: string) => string | null,
): boolean {
  if (initializer === undefined) return false;
  if (ts.isStringLiteral(initializer)) return true;
  if (!ts.isJsxExpression(initializer) || initializer.expression === undefined) return false;
  const value = unwrap(initializer.expression);
  if (isFixedString(value)) return true;
  if (!ts.isIdentifier(value)) return false;
  const declaration = declarationOf(value);
  if (isFixedConst(declaration)) return true;
  if (declaration !== undefined && (ts.isImportSpecifier(declaration) || ts.isImportClause(declaration))) {
    const binding = importBindings(file).get(value.text);
    return binding !== undefined && importedIsFixed(fileName, binding.spec, binding.imported, read);
  }
  return false;
}

/**
 * Each fixed Segmented name in a file, directly (`name`) or through a listed component's prefix (`idPrefix`), read from
 * the tree (minor 1248): a `<Segmented>`, `<TimerFields>` or `<SetFields>` element, open or self-closing.
 */
function fixedNames(fileName: string, text: string, read: (absPath: string) => string | null): string[] {
  const file = parseSource(fileName, text);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) {
      const tag = node.tagName.getText(file);
      const attr = tag === "Segmented" ? "name" : NAME_FROM_PREFIX.includes(tag) ? "idPrefix" : null;
      for (const property of node.attributes.properties) {
        if (attr === null || !ts.isJsxAttribute(property) || property.name.getText(file) !== attr) continue;
        if (isFixedValue(property.initializer, file, fileName, read)) found.push(tag === "Segmented" ? property.getText(file) : `<${tag} ${property.getText(file)}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

describe("minors 444, 493 — a Segmented's radio name is never a fixed string", () => {
  it("every <Segmented …> passes a name built from useId (or a prefix that is), so two mounted strips never share a group", () => {
    const fixed: string[] = [];
    for (const file of sources(SRC)) {
      for (const hit of fixedNames(file, readFileSync(file, "utf8"), readOrNull)) fixed.push(`${relative(SRC, file)}: ${hit}`);
    }
    expect(fixed).toEqual([]);
  });

  it("minor 721: each listed component still builds a Segmented name from its prefix", () => {
    const read = (path: string) => readFileSync(join(SRC, path), "utf8");
    expect(read("features/sectionTimer/TimerFieldGroup.tsx")).toContain("name={`${idPrefix}-");
    const setFields = read("features/workouts/SetFields.tsx");
    expect(setFields).toContain("`${props.idPrefix}-");
    expect(setFields).toContain("<Segmented name={id(");
  });

  it("minor 721: the samples", () => {
    for (const sample of ["<Segmented name={`fixed`} />", '<Segmented name={"fixed"} />', '<TimerFields idPrefix="section-timer" />']) {
      expect(fixedNames("x.tsx", sample, readNothing), sample).toHaveLength(1);
    }
    for (const sample of ["<SetFields idPrefix={`edit-${set.id}`} />", "<TimerFields idPrefix={formId} />", "<Segmented name={id(\"weight-unit\")} />"]) {
      expect(fixedNames("x.tsx", sample, readNothing), sample).toEqual([]);
    }
  });
});

describe("minor 789 — a fixed name in single quotes or in a constant", () => {
  it("minor 789: single quotes and a fixed constant are fixed names", () => {
    for (const sample of [
      "<Segmented name='fixed' />",
      "<Segmented name={'fixed'} />",
      'const NAME = "fixed";\n<Segmented name={NAME} />',
      "const NAME = 'fixed';\n<Segmented name={NAME} />",
      "const NAME = `fixed`;\n<TimerFields idPrefix={NAME} />",
    ]) {
      expect(fixedNames("x.tsx", sample, readNothing), sample).toHaveLength(1);
    }
  });

  it("Review Focus 4: a constant that isn't a fixed string is not one", () => {
    for (const sample of [
      "const id = useId();\n<Segmented name={id} />",
      'const idPrefix = target.kind === "edit" ? `edit-${target.set.id}` : `add-${target.workoutExerciseId}`;\n<SetFields idPrefix={idPrefix} />',
      'const NAME = "a" + suffix;\n<Segmented name={NAME} />',
      "const NAME = `a-${suffix}`;\n<Segmented name={NAME} />",
    ]) {
      expect(fixedNames("x.tsx", sample, readNothing), sample).toEqual([]);
    }
  });
});

describe("minor 1248 — fixed names resolve in scope and through a relative import", () => {
  const fromNames = (text: string) => (absPath: string) => (absPath.endsWith("/names.ts") ? text : null);
  const importing = 'import { NAME } from "./names";\n<Segmented name={NAME} />';

  it("minor 1248: a constant in another function is not the one in scope", () => {
    const sample = 'function A() { const NAME = "fixed"; }\nfunction B() { const NAME = useId(); return <Segmented name={NAME} />; }';
    expect(fixedNames("x.tsx", sample, readNothing)).toEqual([]);
  });

  it("minor 1248: a fixed constant imported from a relative module is a fixed name", () => {
    expect(fixedNames("x.tsx", importing, fromNames('export const NAME = "fixed";'))).toHaveLength(1);
  });

  it("minor 1248: an imported constant that isn't fixed is not one", () => {
    expect(fixedNames("x.tsx", importing, fromNames("export const NAME = `a-${x}`;"))).toEqual([]);
  });

  it("final review: a fixed constant exported through an export list is a fixed name", () => {
    for (const module of ['const NAME = "fixed";\nexport { NAME };', 'const LOCAL = "fixed";\nexport { LOCAL as NAME };']) {
      expect(fixedNames("x.tsx", importing, fromNames(module)), module).toHaveLength(1);
    }
    expect(fixedNames("x.tsx", importing, fromNames("const NAME = useId();\nexport { NAME };"))).toEqual([]);
  });

  it("minor 1248: an import that resolves to no file counts as not fixed, never as an error", () => {
    expect(fixedNames("x.tsx", importing, readNothing)).toEqual([]);
  });
});
