/**
 * Spec 21.0 §6.6 — the query audit document, `docs/security/query-audit.md`: parse its rows, reconcile them with the
 * extracted statements (`query-extract.ts`), write it, and check it. `TIES` (minor 390) lives here too. The check
 * (`checkAuditDocument`) compares the whole document with what `--write` writes, so a hand-edited summary, callers list
 * or anchored list fails too (minor 1024).
 */
import { CATEGORIES, WRITE_COMMAND, type AuditRow, type Extracted } from "./query-extract.js";

const ROW_RE = /^\| `([^`]+)` \| (query|fragment) \| ([^|]+) \| ([^|]+) \| (.*?) \| `([0-9a-f]{12})` \| (.*) \|$/;

export function parseAudit(md: string): AuditRow[] {
  const rows: AuditRow[] = [];
  for (const line of md.split("\n")) {
    const m = ROW_RE.exec(line);
    if (!m) continue;
    rows.push({
      key: m[1]!,
      kind: m[2] as AuditRow["kind"],
      category: m[3]!.trim(),
      status: m[4]!.trim(),
      // `writeAudit`'s `cell` escapes `|` in both cells, so both are unescaped here (minor 1024, final review).
      anchor: m[5]!.trim().replace(/\\\|/g, "|"),
      fingerprint: m[6]!,
      description: m[7]!.trim().replace(/\\\|/g, "|"),
    });
  }
  return rows;
}

const fileOf = (key: string) => key.slice(0, key.indexOf("#"));
const fnOf = (key: string) => key.slice(key.indexOf("#") + 1, key.lastIndexOf("#"));

/**
 * The rows `--write` produces: classifications kept, moved statements matched by fingerprint, changed ones `needs
 * review`. Three passes over all statements (code review #1): every exact match and every moved match is settled
 * before any statement falls back to its key, so a statement inserted mid-function can't push the classifications
 * below it one row down.
 */
export function reconcile(existing: readonly AuditRow[], extracted: readonly Extracted[]): AuditRow[] {
  const unused = new Set(existing);
  const assigned = new Map<Extracted, { row: AuditRow; changed: boolean }>();
  const claim = (s: Extracted, row: AuditRow | undefined, changed: boolean) => {
    if (!row || assigned.has(s)) return;
    unused.delete(row);
    assigned.set(s, { row, changed });
  };
  for (const s of extracted) claim(s, existing.find((r) => unused.has(r) && r.key === s.key && r.fingerprint === s.fingerprint), false);
  for (const s of extracted) {
    if (assigned.has(s)) continue;
    claim(s, existing.find((r) => unused.has(r) && r.fingerprint === s.fingerprint && fileOf(r.key) === s.file && fnOf(r.key) === s.fn), false);
  }
  for (const s of extracted) {
    if (assigned.has(s)) continue;
    claim(s, existing.find((r) => unused.has(r) && r.key === s.key), true);
  }
  return extracted.map((s) => {
    const anchor = s.kind === "fragment" ? (s.callers.length > 0 ? `callers: ${s.callers.join(", ")}` : "callers: none") : undefined;
    const hit = assigned.get(s);
    if (!hit) return { key: s.key, kind: s.kind, category: "uncategorized", status: "needs review", anchor: anchor ?? "—", fingerprint: s.fingerprint, description: "" };
    return {
      ...hit.row,
      key: s.key,
      kind: s.kind,
      fingerprint: s.fingerprint,
      anchor: anchor ?? hit.row.anchor,
      ...(hit.changed ? { status: "needs review" } : {}),
    };
  });
}

/**
 * Minor 390 — the ties the check reads. Each of these anchored statements is keyed by an id from the request, so the
 * anchor's lock proves nothing about it unless its own text ties it to the locked workout. Removing the tie changes
 * the fingerprint, but a reviewer could approve the row again; `sanityIssues` refuses that. Only these rows are checked
 * (the audit's header says so); a tie elsewhere is the reviewer's.
 *
 * Key → `tie`, the full bound expression the statement must hold (minor 744: `AND workout_id = ${parent.workout_id}`,
 * so a tie rebound to a value from the request fails), and `statements`, how many statements the key's function has.
 * A key's ordinal shifts when a statement is added above it, so a changed count fails until the key is re-checked
 * (minor 744). Minor 740 added the six tied statements the first list missed.
 */
export const TIES: Readonly<Record<string, { tie: string; statements: number }>> = {
  "src/repositories/set-entry.prisma.ts#createSet#3": { tie: "AND workout_id = ${parent.workout_id}", statements: 5 },
  "src/repositories/workout.prisma.ts#updateWorkoutExercise#2": { tie: "AND workout_id = ${workoutId}", statements: 6 },
  "src/repositories/workout.prisma.ts#updateWorkoutExercise#3": { tie: "AND workout_id = ${workoutId}", statements: 6 },
  "src/repositories/workout.prisma.ts#deleteWorkoutExercise#2": { tie: "AND workout_id = ${current.workout_id}", statements: 5 },
  "src/repositories/workout-section.prisma.ts#removeWorkoutSection#1": { tie: "AND workout_id = ${pre.workout_id}", statements: 5 },
  "src/repositories/workout-section.prisma.ts#removeWorkoutSection#3": { tie: "AND workout_id = ${pre.workout_id}", statements: 5 },
  "src/repositories/workout-section.prisma.ts#updateWorkoutSection#2": { tie: "AND workout_id = ${pre.workout_id}", statements: 2 },
  "src/repositories/workout-section.prisma.ts#setSectionResult#1": { tie: "AND workout_id = ${pre.workout_id}", statements: 1 },
  "src/repositories/workout-section.prisma.ts#clearSectionResult#1": { tie: "AND workout_id = ${pre.workout_id}", statements: 1 },
  "src/repositories/workout-section.prisma.ts#lockSectionRow#1": { tie: "AND workout_id = ${workoutId}", statements: 1 },
  "src/repositories/workout-section.prisma.ts#lockSectionThenRead#1": { tie: "AND workout_id = ${workoutId}", statements: 1 },
};

/** Minor 391: an anchored row's anchors. The Anchor column holds one key, or several separated by commas. */
export function anchorsOf(row: Pick<AuditRow, "anchor">): string[] {
  return row.anchor
    .replace(/`/g, "")
    .split(",")
    .map((a) => a.trim())
    .filter((a) => a !== "");
}

const CATEGORY_ORDER: string[] = ["user-filtered", "anchored", "shared on purpose", "cross-user maintenance", "fragment", "uncategorized"];

const INTRO = `# Query audit (Spec 21.0)

Every SQL statement in \`apps/api/src\`, read and classified (Spec 21.0 §6.6). The rule everywhere is "you see your own
rows"; the only shared data is the reference catalog. This file is generated and checked: \`apps/api/scripts/query-audit.ts\`
extracts the statements from the TypeScript syntax tree, and a unit test fails when a statement is added, removed or edited
without its row changing here. After any SQL change run \`${WRITE_COMMAND}\`, then set the category of every row it marks
\`needs review\` (the test refuses that status). Then run it once more: the check compares the whole document, so the
summary, the callers lists and the anchored list must be the ones it writes.

What the check can't see. The fingerprint covers each statement's text and every \`\${…}\` in it by name; a fragment chosen outside the template (\`const g = c ? Prisma.sql… : Prisma.empty\`) changes the statement without changing its fingerprint, so review the variable's definition too. An anchored statement keyed by an id from the request must also tie itself to the locked row (\`AND workout_id = \${…}\`); the check reads that tie only for the rows listed in \`TIES\` (\`apps/api/scripts/lib/query-audit-doc.ts\`): ${Object.keys(TIES)
  .map((k) => `\`${k}\``)
  .join(", ")}. Each is checked for its exact bound expression, and a statement added to one of their functions fails until its key is re-checked. For every other anchored row the tie is the reviewer's to read.

Categories:

- **user-filtered**: the statement itself carries a user predicate (\`user_id = $acting\`, \`owner_user_id IS NULL OR owner_user_id = $acting\`, \`id = $acting\` on \`"user"\`, an \`ownership.ts\` helper, or an \`INSERT\` that writes the acting user's id).
- **anchored**: keyed by an id with no user predicate, but tied to an *anchor*: a user-filtered locking statement on the root row earlier in the same transaction (named in the Anchor column; a statement used on several paths names each path's anchor, separated by commas).
- **shared on purpose**: reference data (\`muscle_group\`, \`equipment\`, the catalog's \`owner_user_id IS NULL\` rows), Postgres's own catalogs (\`pg_*\`), or no table at all.
- **cross-user maintenance**: the operator scripts that act on many users (\`account/purge.ts\`, \`records/rebuild.ts\`, \`seed/catalog.ts\`).
- **fragment**: a piece composed into other statements, classified through the callers listed beside it.
`;

const cell = (s: string) => s.replace(/\|/g, "\\|");

export function writeAudit(existing: readonly AuditRow[], extracted: readonly Extracted[]): string {
  const rows = reconcile(existing, extracted);
  const counts = new Map<string, number>();
  for (const r of rows) counts.set(r.category, (counts.get(r.category) ?? 0) + 1);
  const categories = [...counts.keys()].sort((a, b) => (CATEGORY_ORDER.indexOf(a) + 99) % 99 - ((CATEGORY_ORDER.indexOf(b) + 99) % 99) || a.localeCompare(b));
  const review = rows.filter((r) => r.status !== "ok").length;
  const anchored = rows.filter((r) => r.category === "anchored");

  const out: string[] = [INTRO, "## Summary", ""];
  out.push(`${rows.length} statements: ${categories.map((c) => `${counts.get(c)} ${c}`).join(", ")}.${review > 0 ? ` **${review} need review.**` : ""}`, "");
  out.push("### Statements that rely on an earlier check (anchored)", "");
  if (anchored.length === 0) out.push("None.");
  for (const r of anchored) {
    out.push(`- \`${r.key}\` relies on ${anchorsOf(r).map((a) => `\`${a}\``).join(", ") || "`—`"}${r.description ? `: ${r.description}` : ""}`);
  }
  out.push("");

  const files = [...new Set(rows.map((r) => fileOf(r.key)))];
  for (const file of files) {
    out.push(`## ${file}`, "", "| Key | Kind | Category | Status | Anchor / callers | Fingerprint | Description |", "|---|---|---|---|---|---|---|");
    for (const r of rows.filter((x) => fileOf(x.key) === file)) {
      out.push(`| \`${r.key}\` | ${r.kind} | ${r.category} | ${r.status} | ${cell(r.anchor)} | \`${r.fingerprint}\` | ${cell(r.description)} |`);
    }
    out.push("");
  }
  return out.join("\n");
}

/** The staleness and unsafe-call check. An empty list passes. */
export function checkAudit(extracted: readonly Extracted[], rows: readonly AuditRow[], allowlist: Readonly<Record<string, string>>): string[] {
  const failures: string[] = [];
  const byKey = new Map(rows.map((r) => [r.key, r]));
  const keys = new Set(extracted.map((s) => s.key));
  for (const s of extracted) {
    const row = byKey.get(s.key);
    if (!row) failures.push(`${s.file} ${s.fn}: statement ${s.key} has no audit row. Run \`${WRITE_COMMAND}\` and classify it.`);
    else if (row.fingerprint !== s.fingerprint) {
      failures.push(`${s.file} ${s.fn}: statement ${s.key} changed since it was audited. Run \`${WRITE_COMMAND}\` and review it.`);
    }
    for (const call of s.unsafe) {
      if (allowlist[`${s.file}#${s.fn}`] === undefined) failures.push(`${s.file} ${s.fn}: ${call} is not on UNSAFE_ALLOWLIST (statement ${s.key}).`);
    }
  }
  for (const r of rows) {
    if (!keys.has(r.key)) failures.push(`${r.key}: the audit has a row with no statement in code. Run \`${WRITE_COMMAND}\`.`);
    else if (r.status !== "ok" || r.category === "uncategorized") failures.push(`${r.key}: needs review — set its category and mark it ok.`);
    else if (!CATEGORIES.has(r.category)) failures.push(`${r.key}: "${r.category}" is not a category (${[...CATEGORIES].join(", ")}).`);
  }
  return failures;
}

/**
 * Minor 1024: the check `audit:queries` and the unit job run. The rows first, with `checkAudit`'s messages unchanged (a
 * row that needs review fails exactly as before); once they pass, the whole document must be what `--write` writes,
 * since `reconcile` regenerates the summary, the fragments' callers and the anchored list but `checkAudit` never reads
 * them.
 */
export function checkAuditDocument(md: string, extracted: readonly Extracted[], allowlist: Readonly<Record<string, string>>): string[] {
  const rows = checkAudit(extracted, parseAudit(md), allowlist);
  if (rows.length > 0) return rows;
  if (writeAudit(parseAudit(md), extracted) === md) return [];
  return [
    `docs/security/query-audit.md: differs from what \`${WRITE_COMMAND}\` writes (for example the summary, a callers list, the anchored list, the intro, a cell's spacing or the final newline). Run it and commit the result.`,
  ];
}
