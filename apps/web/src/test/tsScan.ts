import ts from "typescript";

/**
 * Every call in `code` whose callee is `name(…)`, `x.name(…)` or `x?.name(…)` for a name in `names`, read with the
 * TypeScript compiler (as TSX for a `.tsx` file), so a call wrapped over lines is one call (minor 888's lesson). `line`
 * is the call's 1-based line. The regroup-read scan (minor 833) and the direct-report scan (minor 1065) read with it.
 */
export function callsNamed(fileName: string, code: string, names: readonly string[]): { call: ts.CallExpression; line: number }[] {
  const file = ts.createSourceFile(fileName, code, ts.ScriptTarget.Latest, true, fileName.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found: { call: ts.CallExpression; line: number }[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : null;
      if (name !== null && names.includes(name)) found.push({ call: node, line: file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1 });
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}
