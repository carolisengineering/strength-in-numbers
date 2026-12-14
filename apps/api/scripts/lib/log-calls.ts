import ts from "typescript";

/**
 * Refactor 2 PR 2 — every pino log call in a source file, read from the syntax tree (as `query-extract.ts` reads SQL),
 * for the log naming scan (`test/unit/log-names-scan.test.ts`).
 *
 * A log call is `<receiver>.<level>(…)` (optional chaining included) where the level is one of pino's six and the
 * receiver's last name is `log`, `logger` or `sink`, or ends in `Log` / `Logger` / `Sink` (`bootLogger`, `this.#log`),
 * or the receiver is a request logger under any name. A level call on any other receiver (`console` excepted) is
 * reported by `missedLevelCalls`, so a logger under a new name fails the scan instead of hiding from it.
 *
 * The receiver is `"request"` when it is the `log` of `request` / `req` / `reply` or of a parameter typed
 * `FastifyRequest` / `FastifyReply`, a `.child(…)` of one, or a name the file binds to one of those (`const l = …`,
 * `const { log } = request`) or declares as a parameter typed `FastifyBaseLogger` (a union with it included) or
 * `FastifyRequest["log"]` (the route helpers take `request.log` that way). Names are tracked per file, not per scope: a
 * file that also uses the same name for another logger has those calls read as request calls too, so the scan can only
 * fail on them, never miss one. A request logger it can't see this way (an untyped hook parameter under another name)
 * is read as `"other"`: its field names are still checked, only the bound-field rule skips it.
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
const LOGGER_NAME = /^(log|logger|sink)$|[a-z0-9](Log|Logger|Sink)$/;
const REQUEST_NAMES = ["request", "req", "reply"];
const REQUEST_TYPES = new Set(["FastifyRequest", "FastifyReply"]);

/** A level call whose receiver the reader doesn't take for a logger. */
export interface MissedLevelCall {
  path: string;
  line: number;
  /** The receiver's source text. */
  receiver: string;
}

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
  return scan(path, code).calls;
}

export function missedLevelCalls(path: string, code: string): MissedLevelCall[] {
  return scan(path, code).missed;
}

function scan(path: string, code: string): { calls: LogCall[]; missed: MissedLevelCall[] } {
  const sf = ts.createSourceFile(path, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const requestAliases = new Set<string>();
  const requestOwners = new Set(REQUEST_NAMES);
  const typeName = (t: ts.TypeReferenceNode): string => t.typeName.getText(sf);

  /** `FastifyBaseLogger`, a union holding it, or `FastifyRequest["log"]` / `FastifyReply["log"]`. */
  const isLoggerType = (t: ts.TypeNode): boolean => {
    if (ts.isTypeReferenceNode(t)) return typeName(t) === "FastifyBaseLogger";
    if (ts.isUnionTypeNode(t)) return t.types.some(isLoggerType);
    if (ts.isIndexedAccessTypeNode(t)) {
      const { objectType, indexType } = t;
      return (
        ts.isTypeReferenceNode(objectType) &&
        REQUEST_TYPES.has(typeName(objectType)) &&
        ts.isLiteralTypeNode(indexType) &&
        ts.isStringLiteral(indexType.literal) &&
        indexType.literal.text === "log"
      );
    }
    return false;
  };

  const isRequestLog = (e: ts.Expression): boolean => {
    const x = unwrap(e);
    if (ts.isIdentifier(x)) return requestAliases.has(x.text);
    if (ts.isPropertyAccessExpression(x) && x.name.text === "log") {
      const owner = unwrap(x.expression);
      return ts.isIdentifier(owner) && requestOwners.has(owner.text);
    }
    if (ts.isCallExpression(x) && ts.isPropertyAccessExpression(x.expression) && x.expression.name.text === "child") {
      return isRequestLog(x.expression.expression);
    }
    return false;
  };

  // First pass: request and reply parameters under any name.
  const collectOwners = (node: ts.Node): void => {
    if (ts.isParameter(node) && ts.isIdentifier(node.name) && node.type && ts.isTypeReferenceNode(node.type) && REQUEST_TYPES.has(typeName(node.type))) {
      requestOwners.add(node.name.text);
    }
    ts.forEachChild(node, collectOwners);
  };
  collectOwners(sf);

  // Second pass: the names bound to a request logger.
  const collect = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && node.initializer) {
      if (ts.isIdentifier(node.name) && isRequestLog(node.initializer)) requestAliases.add(node.name.text);
      const init = unwrap(node.initializer);
      if (ts.isObjectBindingPattern(node.name) && ts.isIdentifier(init) && requestOwners.has(init.text)) {
        for (const el of node.name.elements) {
          const key = el.propertyName ?? el.name;
          if (ts.isIdentifier(key) && key.text === "log" && ts.isIdentifier(el.name)) requestAliases.add(el.name.text);
        }
      }
    }
    if (ts.isParameter(node) && ts.isIdentifier(node.name) && node.type && isLoggerType(node.type)) {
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
  const missed: MissedLevelCall[] = [];
  const lineOf = (node: ts.Node): number => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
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
          line: lineOf(node),
          receiver: isRequestLog(receiver) ? "request" : "other",
          level: node.expression.name.text,
          keys,
          message,
        });
      } else if (name !== "console") {
        missed.push({ path, line: lineOf(node), receiver: receiver.getText(sf) });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return { calls, missed };
}
