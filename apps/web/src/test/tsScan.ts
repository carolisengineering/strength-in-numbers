import ts from "typescript";

/**
 * Syntax-only helpers for the source scans: one file at a time with `ts.createSourceFile`, never a `ts.Program` or a
 * type checker, so a scan stays fast and reads a file exactly as written.
 */

/** `code` parsed as `fileName` (TSX for a `.tsx` name), with parent links set. */
export function parseSource(fileName: string, code: string): ts.SourceFile {
  return ts.createSourceFile(fileName, code, ts.ScriptTarget.Latest, true, fileName.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
}

/** The 1-based line `node` starts on. */
export function lineOf(file: ts.SourceFile, node: ts.Node): number {
  return file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
}

/**
 * Every call in `code` whose callee is `name(…)`, `x.name(…)` or `x?.name(…)` for a name in `names`, read with the
 * TypeScript compiler (as TSX for a `.tsx` file), so a call wrapped over lines is one call (minor 888's lesson). `line`
 * is the call's 1-based line. `observability/reportUnexpected.test.ts` reads the feature reporters' and the Hevy
 * reporters' calls with it.
 */
export function callsNamed(fileName: string, code: string, names: readonly string[]): { call: ts.CallExpression; line: number }[] {
  const file = parseSource(fileName, code);
  const found: { call: ts.CallExpression; line: number }[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : null;
      if (name !== null && names.includes(name)) found.push({ call: node, line: lineOf(file, node) });
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

/** What a local name is bound to by an import: the module and the exported name (`"default"` or `"*"`). */
export interface ImportBinding {
  spec: string;
  imported: string;
}

/** Each local name a value import binds, keyed by that name. `import type` and inline `type` names are left out. */
export function importBindings(file: ts.SourceFile): Map<string, ImportBinding> {
  const bindings = new Map<string, ImportBinding>();
  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    const clause = statement.importClause;
    if (clause === undefined || clause.isTypeOnly) continue;
    const spec = statement.moduleSpecifier.text;
    if (clause.name !== undefined) bindings.set(clause.name.text, { spec, imported: "default" });
    const named = clause.namedBindings;
    if (named === undefined) continue;
    if (ts.isNamespaceImport(named)) bindings.set(named.name.text, { spec, imported: "*" });
    else
      for (const element of named.elements) {
        if (element.isTypeOnly) continue;
        bindings.set(element.name.text, { spec, imported: (element.propertyName ?? element.name).text });
      }
  }
  return bindings;
}

/** The declaration of `text` among a binding name's identifiers: the variable or parameter itself, or a destructured element. */
function inBindingName(name: ts.BindingName, text: string, owner: ts.Node): ts.Node | undefined {
  if (ts.isIdentifier(name)) return name.text === text ? owner : undefined;
  for (const element of name.elements) {
    if (ts.isOmittedExpression(element)) continue;
    const found = inBindingName(element.name, text, element);
    if (found !== undefined) return found;
  }
  return undefined;
}

function inVariableList(list: ts.VariableDeclarationList, text: string): ts.Node | undefined {
  for (const declaration of list.declarations) {
    const found = inBindingName(declaration.name, text, declaration);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** A declaration of `text` made directly by one of a block's statements (not inside a nested block or function). */
function inStatements(statements: ts.NodeArray<ts.Statement>, text: string): ts.Node | undefined {
  for (const statement of statements) {
    if (ts.isVariableStatement(statement)) {
      const found = inVariableList(statement.declarationList, text);
      if (found !== undefined) return found;
    } else if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && statement.name?.text === text) {
      return statement;
    } else if (ts.isImportDeclaration(statement)) {
      const clause = statement.importClause;
      if (clause?.name?.text === text) return clause;
      const named = clause?.namedBindings;
      if (named !== undefined && ts.isNamespaceImport(named) && named.name.text === text) return named;
      if (named !== undefined && ts.isNamedImports(named)) {
        const element = named.elements.find((e) => e.name.text === text);
        if (element !== undefined) return element;
      }
    }
  }
  return undefined;
}

/** A declaration of `text` that `scope` makes itself, or `undefined` when `scope` is no scope or makes none. */
function declaredIn(scope: ts.Node, text: string): ts.Node | undefined {
  if (ts.isSourceFile(scope) || ts.isBlock(scope) || ts.isModuleBlock(scope)) return inStatements(scope.statements, text);
  if (ts.isCaseClause(scope) || ts.isDefaultClause(scope)) return inStatements(scope.statements, text);
  if (ts.isFunctionLike(scope)) {
    for (const parameter of scope.parameters) {
      const found = inBindingName(parameter.name, text, parameter);
      if (found !== undefined) return found;
    }
    if ((ts.isFunctionExpression(scope) || ts.isClassExpression(scope)) && scope.name?.text === text) return scope;
    return undefined;
  }
  if ((ts.isForStatement(scope) || ts.isForOfStatement(scope) || ts.isForInStatement(scope)) && scope.initializer !== undefined) {
    return ts.isVariableDeclarationList(scope.initializer) ? inVariableList(scope.initializer, text) : undefined;
  }
  if (ts.isCatchClause(scope) && scope.variableDeclaration !== undefined) {
    return inBindingName(scope.variableDeclaration.name, text, scope.variableDeclaration);
  }
  return undefined;
}

/**
 * Minor 1245: the innermost declaration of `name.text` in scope at `name`: a `VariableDeclaration`, a destructured
 * `BindingElement`, a `ParameterDeclaration`, a function or class declaration, or an import specifier, clause or
 * namespace import. Scopes are a block, the source file, a function's parameters and body, a `for` initializer and a
 * `catch` clause; a declaration anywhere in its scope counts, before the use or after it. `undefined` when none is in
 * scope (a global, or a name declared only in another function).
 */
export function declarationOf(name: ts.Identifier): ts.Node | undefined {
  for (let scope: ts.Node | undefined = name.parent; scope !== undefined; scope = scope.parent) {
    const found = declaredIn(scope, name.text);
    if (found !== undefined) return found;
  }
  return undefined;
}
