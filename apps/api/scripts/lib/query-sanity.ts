/**
 * Spec 21.0 AC21 — category sanity: coarse machine checks behind the human classification in the query audit.
 */
import { CATEGORIES, MODEL_DELEGATES, MODEL_OPS, nameRe, namesIn, type AuditRow, type Extracted } from "./query-extract.js";
import { TIES, anchorsOf } from "./query-audit-doc.js";

/**
 * A user predicate in the statement's own text (code review #3: a predicate, not a mention of the column):
 * - `user_id = ${…}` / `owner_user_id = ${…}` (a filter or a join condition binding a value), or an `ownership.ts`
 *   helper call;
 * - an `INSERT` whose column list writes `user_id` / `owner_user_id` (it inserts the acting user's row);
 * - the `"user"` table itself keyed by id or by the token's subject (`auth_sub`, Spec 21.1 AC15's raw lookup), or
 *   inserted (provisioning, §6.7 #23), and the same through the Prisma `user` delegate keyed by id or the token's subject;
 * - a reference to one of `userFragments`: the names callers use for fragments whose own text is user-filtered.
 */
export function hasUserPredicate(text: string, userFragments: readonly string[] = []): boolean {
  if (/(?:^|[^\w])(?:owner_)?user_id\s*=\s*\$\{/.test(text) || /\$\{owned[A-Z]\w*\(/.test(text)) return true;
  if (/^INSERT INTO "\w+"\s*\([^)]*\b(?:owner_)?user_id\b/.test(text)) return true;
  if (/^INSERT INTO "user"/.test(text)) return true;
  if (/\b(?:FROM|UPDATE)\s+"user"/.test(text) && /(?<![\w.])(?:id|auth_sub)\s*=\s*\$\{/.test(text)) return true;
  if (/\.user\.\w+\(\{\s*where:\s*\{\s*(id|authSub)\b/.test(text)) return true;
  return userFragments.some((name) => new RegExp(`\\$\\{${name.replace(/[$]/g, "\\$")}(?![\\w$])`).test(text));
}

const SHARED_TABLES = new Set(["muscle_group", "equipment"]);
/** Reference tables, and Postgres's own catalogs (`pg_roles`, `pg_class`, …), which hold no user data (Spec 21.1). */
const isSharedTable = (t: string) => SHARED_TABLES.has(t) || t.startsWith("pg_");

/** Only reference data, the catalog's shared rows (`owner_user_id IS NULL`), Postgres's catalogs, or no table at all. */
export function touchesOnlySharedData(text: string): boolean {
  const { tables, delegates } = tablesOf(text);
  return (
    tables.every((t) => isSharedTable(t) || (t === "exercise" && /owner_user_id IS NULL/i.test(text))) &&
    delegates.every((d) => SHARED_DELEGATES.has(d))
  );
}

/** `<x>.<delegate>.<op>(` for every operation in `MODEL_OPS` (the extraction's own list), in its order. */
const MODEL_CALL_RE = new RegExp(`\\.(\\w+)\\.(?:${[...MODEL_OPS].map((op) => op.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})\\(`, "g");
const SHARED_DELEGATES = new Set(["muscleGroup", "equipment"]);

/**
 * The statement's text with the text of every fragment it names appended (to a small depth), for table detection.
 * `fragmentsIn(file)` maps the names `file` knows to each fragment's text and file (minor 773), and a fragment's own
 * body is read with the names of the file it was written in, so a chain across files is followed (code review).
 */
export function expandFragments(
  text: string,
  file: string,
  fragmentsIn: (file: string) => ReadonlyMap<string, { text: string; file: string }>,
  depth = 3,
): string {
  let out = text;
  for (const [name, body] of fragmentsIn(file)) {
    if (nameRe(name).test(text)) out += " " + (depth > 0 ? expandFragments(body.text, body.file, fragmentsIn, depth - 1) : body.text);
  }
  return out;
}

/** Tables a statement touches, its fragments' included: SQL table names and Prisma model delegates. */
function tablesOf(text: string): { tables: string[]; delegates: string[] } {
  return {
    tables: [...text.matchAll(/\b(?:FROM|JOIN|INTO|UPDATE)\s+"?([a-z_]+)"?/gi)].map((m) => m[1]!.toLowerCase()),
    delegates: [...text.matchAll(MODEL_CALL_RE)].map((m) => m[1]!).filter((d) => MODEL_DELEGATES.has(d)),
  };
}

/**
 * AC21 — every check behind the human classification, over the whole audit. An empty list passes.
 * - user-filtered: a user predicate in the statement's own text (or a call of a user-filtered fragment);
 * - shared on purpose: only reference data or the catalog's shared rows, its fragments' tables included;
 * - cross-user maintenance: only in the three operator scripts;
 * - anchored: each anchor it names exists, is user-filtered, and locks or inserts the root row (minor 391), and a row
 *   listed in `ties` still holds its tie (minor 390). `ties` is `TIES` unless the caller passes its own: a fixture
 *   over made-up files passes `{}`;
 * - fragment: lists its callers, each classified, and a fragment over owned tables only has callers that are
 *   user-filtered, anchored, maintenance or fragments themselves (§6.7 #17).
 */
export function sanityIssues(
  rows: readonly AuditRow[],
  extracted: readonly Extracted[],
  ties: Readonly<Record<string, { tie: string; statements: number }>> = TIES,
): string[] {
  const issues: string[] = [];
  const byKey = new Map(rows.map((r) => [r.key, r]));
  const textOf = new Map(extracted.map((s) => [s.key, s.text]));
  // Minor 743: a fragment is also known by its aliases, so a caller through an alias is read like a direct caller.
  // Minor 773: only by the names the statement's own file knows it by.
  const fileOf = new Map(extracted.map((s) => [s.key, s.file]));
  const fragmentRows = extracted.filter((s) => s.kind === "fragment");
  const keysOfFragment = (s: Extracted) => s.knownAs ?? [`${s.file}#${fragmentLabel(s)}`];
  const perFile = new Map<string, { fragments: Map<string, { text: string; file: string }>; userFragments: string[] }>();
  const namesFor = (file: string) => {
    let known = perFile.get(file);
    if (!known) {
      known = {
        fragments: new Map(fragmentRows.flatMap((s) => namesIn(file, keysOfFragment(s)).map((name) => [name, { text: s.text, file: s.file }] as const))),
        userFragments: fragmentRows.filter((s) => hasUserPredicate(s.text)).flatMap((s) => namesIn(file, keysOfFragment(s))),
      };
      perFile.set(file, known);
    }
    return known;
  };
  const ownsData = (text: string, file: string) => {
    const { tables, delegates } = tablesOf(expandFragments(text, file, (f) => namesFor(f).fragments));
    return tables.some((t) => !isSharedTable(t) && !(t === "exercise" && /owner_user_id IS NULL/i.test(text))) || delegates.some((d) => !SHARED_DELEGATES.has(d));
  };
  for (const r of rows) {
    const text = textOf.get(r.key) ?? "";
    const file = fileOf.get(r.key) ?? r.key.slice(0, r.key.indexOf("#"));
    const { userFragments } = namesFor(file);
    if ((r.category === "fragment") !== (r.kind === "fragment")) issues.push(`${r.key}: a ${r.kind} classified "${r.category}"`);
    switch (r.category) {
      case "user-filtered":
        if (!hasUserPredicate(text, userFragments)) issues.push(`${r.key}: user-filtered, but its text has no user predicate`);
        break;
      case "shared on purpose":
        if (ownsData(text, file)) issues.push(`${r.key}: shared on purpose, but it (or a fragment it uses) touches user data`);
        break;
      case "cross-user maintenance":
        if (!/^src\/(account\/purge|records\/rebuild|seed\/catalog)\.ts#/.test(r.key)) issues.push(`${r.key}: cross-user maintenance outside the operator scripts`);
        break;
      case "anchored": {
        const names = anchorsOf(r);
        for (const name of names.length > 0 ? names : [r.anchor]) {
          const anchor = byKey.get(name);
          const anchorText = anchor ? (textOf.get(anchor.key) ?? "") : "";
          if (!anchor || anchor.category !== "user-filtered" || !/FOR (UPDATE|SHARE)\b|^INSERT\b/i.test(anchorText)) {
            issues.push(`${r.key}: its anchor ${name} is missing, not user-filtered, or neither locks nor inserts`);
          }
        }
        break;
      }
      case "fragment": {
        const callers = r.anchor.replace(/^callers: /, "").split(", ").filter((k) => k !== "none" && k !== "");
        if (callers.length === 0 && !r.key.startsWith("src/repositories/ownership.ts#")) issues.push(`${r.key}: a fragment with no callers`);
        const owned = ownsData(text, file);
        for (const c of callers) {
          const row = byKey.get(c);
          if (!row || !CATEGORIES.has(row.category)) issues.push(`${r.key}: caller ${c} is not classified`);
          else if (owned && row.category === "shared on purpose") issues.push(`${r.key}: caller ${c} is shared on purpose, but the fragment reads user data`);
        }
        break;
      }
    }
  }
  for (const [key, { tie, statements }] of Object.entries(ties)) {
    if (byKey.get(key)?.category !== "anchored") {
      issues.push(`${key}: listed in TIES, but it is not an anchored row`);
      continue;
    }
    if (!(textOf.get(key) ?? "").includes(tie)) issues.push(`${key}: its tie ("${tie}") is gone`);
    const fn = key.slice(0, key.lastIndexOf("#"));
    const n = extracted.filter((s) => `${s.file}#${s.fn}` === fn).length;
    if (n !== statements) issues.push(`${key}: ${fn} now has ${n} statements, not ${statements}: check the key still names the tied statement, then update TIES`);
  }
  return issues;
}

/** The name a fragment is referred to by in its callers' text (the label `extractStatements` searched for). */
function fragmentLabel(s: Extracted): string {
  return s.label ?? s.fn;
}
