import ts from "typescript";

/**
 * Refactor 2 PR 2 — every pino log call in a source file, read from the syntax tree (as `query-extract.ts` reads SQL),
 * for the log naming scan (`test/unit/log-names-scan.test.ts`).
 *
 * A log call is `<receiver>.<level>(…)` (optional chaining included) where the level is one of pino's six and the
 * receiver's last name is `log`, `logger`, or ends in `Log` / `Logger` (`bootLogger`, `this.#log`), or the receiver is a
 * request logger under any name.
 *
 * The receiver is `"request"` when it is `request.log` / `req.log`, a `.child(…)` of one, or a name the file binds to
 * one of those or declares as a `FastifyBaseLogger` parameter (the route helpers take `request.log` that way). Names
 * are tracked per file, not per scope: a file that also uses the same name for another logger has those calls read as
 * request calls too, so the scan can only fail on them, never miss one.
 */

export interface LogCall {
  /** Path relative to `apps/api`. */
  path: string;
  /** 1-based line of the call. */
  line: number;
  receiver: "request" | "other";
  level: string;
  /** The field object's keys; `[]` for a message-only call; `null` when they can't be read (not a literal, a spread, a computed key). */
  keys: string[] | null;
  message: { kind: "literal"; text: string } | { kind: "dynamic" } | null;
}

const LEVELS = new Set(["trace", "debug", "info", "warn", "error", "fatal"]);
const LOGGER_NAME = /^(log|logger)$|[a-z0-9](Log|Logger)$/;
const REQUEST_NAMES = new Set(["request", "req"]);

const unwrap = (e: ts.Expression): ts.Expression => {
  let x = e;
  while (ts.isParenthesizedExpression(x) || ts.isNonNullExpression(x) || ts.isAsExpression(x)) x = x.expression;
  return x;
};

const lastName = (e: ts.Expression): string | undefined => {
  const x = unwrap(e);
  if (ts.isIdentifier(x)) return x.text;
  if (ts.isPropertyAccessExpression(x)) return x.name.text.replace(/^#/, "");
  return undefined;
};

export function logCallsIn(path: string, code: string): LogCall[] {
  const sf = ts.createSourceFile(path, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const requestAliases = new Set<string>();

  const isRequestLog = (e: ts.Expression): boolean => {
    const x = unwrap(e);
    if (ts.isIdentifier(x)) return requestAliases.has(x.text);
    if (ts.isPropertyAccessExpression(x) && x.name.text === "log") {
      const owner = unwrap(x.expression);
      return ts.isIdentifier(owner) && REQUEST_NAMES.has(owner.text);
    }
    if (ts.isCallExpression(x) && ts.isPropertyAccessExpression(x.expression) && x.expression.name.text === "child") {
      return isRequestLog(x.expression.expression);
    }
    return false;
  };

  // First pass: the names bound to a request logger.
  const collect = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && isRequestLog(node.initializer)) {
      requestAliases.add(node.name.text);
    }
    if (ts.isParameter(node) && ts.isIdentifier(node.name) && node.type && ts.isTypeReferenceNode(node.type) && node.type.typeName.getText(sf) === "FastifyBaseLogger") {
      requestAliases.add(node.name.text);
    }
    ts.forEachChild(node, collect);
  };
  collect(sf);

  const keysOf = (obj: ts.ObjectLiteralExpression): string[] | null => {
    const keys: string[] = [];
    for (const p of obj.properties) {
      if (ts.isShorthandPropertyAssignment(p)) keys.push(p.name.text);
      else if ((ts.isPropertyAssignment(p) || ts.isMethodDeclaration(p)) && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name))) keys.push(p.name.text);
      else return null;
    }
    return keys;
  };

  /** An object literal, or a `c ? {…} : {…}` choice between two: the union of their keys (first branch first). */
  const fieldKeys = (e: ts.Expression): string[] | null => {
    const x = unwrap(e);
    if (ts.isObjectLiteralExpression(x)) return keysOf(x);
    if (ts.isConditionalExpression(x)) {
      const a = fieldKeys(x.whenTrue);
      const b = fieldKeys(x.whenFalse);
      return a === null || b === null ? null : [...new Set([...a, ...b])];
    }
    return null;
  };

  const messageOf = (arg: ts.Expression | undefined): LogCall["message"] => {
    if (!arg) return null;
    const x = unwrap(arg);
    if (ts.isStringLiteral(x) || ts.isNoSubstitutionTemplateLiteral(x)) return { kind: "literal", text: x.text };
    return { kind: "dynamic" };
  };

  const calls: LogCall[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && LEVELS.has(node.expression.name.text)) {
      const receiver = node.expression.expression;
      const name = lastName(receiver);
      if ((name !== undefined && LOGGER_NAME.test(name)) || isRequestLog(receiver)) {
        const [first, second] = node.arguments;
        let keys: string[] | null;
        let message: LogCall["message"];
        const f = first ? unwrap(first) : undefined;
        if (f === undefined) {
          keys = [];
          message = null;
        } else if (ts.isObjectLiteralExpression(f) || ts.isConditionalExpression(f)) {
          keys = fieldKeys(f);
          message = messageOf(second);
        } else if (ts.isStringLiteral(f) || ts.isNoSubstitutionTemplateLiteral(f) || ts.isTemplateExpression(f)) {
          keys = [];
          message = messageOf(f);
        } else {
          keys = null;
          message = messageOf(second);
        }
        calls.push({
          path,
          line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
          receiver: isRequestLog(receiver) ? "request" : "other",
          level: node.expression.name.text,
          keys,
          message,
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return calls;
}
