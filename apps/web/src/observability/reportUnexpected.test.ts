import { readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

import { ApiError } from "../api/problem";
import { observability } from "../test/observabilityStub";
import { filesUnder } from "../test/sourceScan";
import { callsNamed, importBindings, lineOf, parseSource } from "../test/tsScan";
import { reportUnexpected } from "./reportUnexpected";
import { reportUnexpected as reportWorkoutUnexpected } from "../features/workouts/reportUnexpected";
import { reportRoutineUnexpected } from "../features/routines/reportRoutine";
import { reportExerciseUnexpected } from "../features/exercises/exerciseErrors";
import { reportAccountUnexpected } from "../features/account/reportAccount";
import { reportHevyReadFailure, reportHevySendReadFailure } from "../features/hevy/client/hevyErrors";
import { reportMeUnexpected } from "../features/me/reportMe";
import { REPORT_SOURCES, REPORT_TAG_KEYS } from "./reportSources";
import { apiError, blankProblem } from "../test/problems";

const api = (status: number, slug = "about:blank") =>
  slug === "about:blank" ? blankProblem(status, { requestId: "req-1" }) : apiError(status, slug, { requestId: "req-1" });

describe("refactor PR 5 — reportUnexpected reports what the generic classifier calls unknown", () => {
  it("reports an unknown failure with the caller's source and op, and nothing else", () => {
    const error = new TypeError("boom");
    reportUnexpected("history", "load-history", error);
    expect(observability.reportError).toHaveBeenCalledTimes(1);
    expect(observability.reportError).toHaveBeenCalledWith(error, { source: "history", op: "load-history" });
  });

  it("reports an unrecognized problem", () => {
    const error = api(409, "something-new");
    reportUnexpected("exercises", "delete-exercise", error);
    expect(observability.reportError).toHaveBeenCalledWith(error, { source: "exercises", op: "delete-exercise" });
  });

  it.each([
    ["network", ApiError.network("req-1", new Error("down"))],
    ["401", api(401)],
    ["404", api(404, "not-found")],
    ["422", api(422, "validation-error")],
    ["500", api(500)],
  ])("does not report an expected failure: %s", (_label, error) => {
    reportUnexpected("history", "load-history", error);
    expect(observability.reportError).not.toHaveBeenCalled();
  });
});

// The fix PR's (#392) operation-to-source table, now written at each call: every literal call names the source
// that owns its operation. Refactor 2 PR 3a §3.2: it holds every op a report names, each under its one source.
const SOURCE_OF_OP: Readonly<Record<string, string>> = {
  "load-history": "history",
  "load-records": "records",
  "load-progress-list": "progress",
  "load-progress-series": "progress",
  "load-exercise-usage": "exercises",
  "update-exercise": "exercises",
  "fork-exercise": "exercises",
  "delete-exercise": "exercises",
  "load-exercise-routines": "exercises",
  // Refactor PR 6a: the workout reads that report through useReportedFailure (a GET answers no workout 409 slug).
  "load-workout": "workouts",
  "load-active": "workouts",
  // Minor 1065: the direct reportError calls in features/workouts/ that name an op (calls outside workouts aren't read).
  "after-log": "workouts",
  // Refactor 2 PR 3b §4.4: failures nobody shows.
  "update-note-lost": "workouts",
  "after-undo": "workouts",
  "finish-listener": "workouts",
  "auto-push-check": "hevy-send",
  "auto-push-run": "hevy-send",
  "gone-path": "workouts",
  "landed-reads": "workouts",
  regroup: "workouts",
  "regroup-stop": "workouts",
  // Refactor 2 PR 3a §3.2: every other op a direct report names.
  "boundary-root": "app",
  "boundary-app": "app",
  "parse-response": "api-schema",
  "save-file": "account-export",
  "parse-sync": "catalog-sync-schema",
  "stale-cursor": "history",
  "unknown-record-type": "records",
  "unknown-record-unit": "records",
  "apply-synced": "workout-outbox",
  "enqueue-refused": "workout-outbox",
  "synced-callback": "workout-outbox",
  "finish-landing": "workout-outbox",
  // Spec 06.6 AC18: a throw from the provider's cache writes for another tab's outcome.
  "remote-outcome": "workout-outbox",
  file: "hevy",
  "import-report": "hevy",
  routine: "hevy-import",
  summary: "hevy-import",
  run: "hevy-import",
  batch: "hevy-import",
  "send-registry-listener": "hevy-send",
  "send-refresh": "hevy-send",
  // Minor 1333 (refactor 2 PR 3a): the routine import's create, an ApiError it has no sentence for.
  "create-exercise-import": "routine-import",
  // Refactor 2 PR 3a final review: the Hevy reporters' ops (hevyReports).
  verify: "hevy",
  templates: "hevy",
  "mapping-put": "hevy",
  "create-template": "hevy-send",
  "check-template": "hevy-send",
  begin: "hevy-send",
  "find-copy": "hevy-send",
  "hevy-post": "hevy-send",
  "hevy-put": "hevy-send",
  complete: "hevy-send",
  release: "hevy-send",
  // Refactor 2 PR 3a §3.4: the literal ops the workouts and routines reporters' calls name.
  "create-set": "workouts",
  discard: "workouts",
  "start-workout": "workouts",
  "update-note": "workouts",
  "update-details": "workouts",
  "change-time": "workouts",
  "log-result-edit": "workouts",
  // Refactor 2 PR 3b §4.3: the live twin.
  "log-result": "workouts",
  // Refactor 2 PR 3b §4.3: the Hevy reads (useReportedFailure with the Hevy read reporters).
  "load-mapping": "hevy",
  "load-templates": "hevy",
  "load-hevy-user": "hevy",
  "load-hevy-link": "hevy-send",
  // Refactor 2 PR 3b §4.3: the me gate, Profile save, account delete and the export request.
  "load-me": "me",
  "update-me": "me",
  "delete-account": "account",
  "export-account": "account",
  // Refactor 2 PR 3b §4.3: sign-in and sign-out.
  "token-lost": "auth",
  "second-401": "auth",
  callback: "auth",
  login: "auth",
  "keep-routine": "routines",
  "delete-routine": "routines",
  "load-routine": "routines",
  "load-routines": "routines",
  "save-routine": "routines",
  "after-save": "routines",
  "validate-draft": "routines",
  // Refactor 2 PR 3b §4.1: the window nets.
  error: "window",
  "unhandled-rejection": "window",
  csp: "window",
};

/** Refactor 2 PR 3a §3.2: the ops more than one source names, each with the sources that may. */
const SHARED_OPS: Readonly<Record<string, readonly string[]>> = {
  read: ["workout-storage", "workout-rest", "workout-drafts", "catalog-storage", "hevy-import", "device-preference"],
  write: ["workout-storage", "workout-rest", "workout-drafts", "catalog-storage", "device-preference"],
  remove: ["workout-storage", "workout-drafts", "catalog-storage", "user-data"],
  "create-exercise": ["routine-import", "hevy", "exercises"],
  finish: ["hevy-import", "workouts"],
  "mapping-patch": ["hevy", "hevy-send"],
};

/**
 * Refactor 2 PR 3a §3.2: the files whose report call passes its `source` or `op` (or the whole context) on from its own
 * caller, each with how many such calls it holds and where those values are fixed. Anything such a call writes as a
 * literal is still checked, and a file whose count changes fails the scan, so a new call there can't pass unread (final
 * review).
 */
const FORWARDERS: Readonly<Record<string, { passes: number; why: string }>> = {
  "observability/makeReporter.ts": { passes: 1, why: "every feature reporter (refactor 2 PR 3a §3.4); their calls are read by featureReports and reportCallsIn" },
  "features/hevy/client/hevyErrors.ts": { passes: 2, why: "reportHevyError and reportHevyFailure pass their caller's source and op on" },
  "features/hevy/mapping/useMappingMutations.ts": { passes: 1, why: "reportMappingFailure passes its caller's op (and an optional source) on" },
  "features/hevy/send/useSendToHevy.ts": { passes: 1, why: "runSend's report(op, error); its ops are runSend's literals" },
  "features/workouts/outbox/outbox.ts": { passes: 1, why: "reportStorage(error, op), op a StorageOp" },
  "features/workouts/outbox/landedStore.ts": { passes: 1, why: "the default report(error, op), op a StorageOp" },
  "features/workouts/drafts/draftStore.ts": { passes: 2, why: "the default report(error, op, reason?), op a StorageOp; reason StoredFile's, on an unreadable file" },
  "features/workouts/restStore.ts": { passes: 1, why: "the default report(error, op), op a StorageOp" },
  "features/catalog/catalogStore.ts": { passes: 1, why: "guarded(op, …), op a StorageOp" },
  // Refactor 2 PR 3b §4.4: each device preference's onRefused(op), op "read" or "write" (DevicePreference's).
  "ui/theme.ts": { passes: 1, why: "onRefused(op), op DevicePreference's read or write" },
  "ui/keepAwake.ts": { passes: 1, why: "onRefused(op), op DevicePreference's read or write" },
  "ui/hevyAutoPush.ts": { passes: 1, why: "onRefused(op), op DevicePreference's read or write" },
};

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..");
const sources = filesUnder(SRC, /\.tsx?$/)
  .filter((p) => !/\.test\.tsx?$/.test(p) && !p.includes(`${join("src", "test")}/`))
  .map((p) => ({ path: relative(SRC, p), text: readFileSync(p, "utf8") }));

const isLiteral = (node: ts.Expression): node is ts.StringLiteral | ts.NoSubstitutionTemplateLiteral =>
  ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node);

/** The table's answer for one literal pair. */
const opAgrees = (source: string, op: string): boolean => SOURCE_OF_OP[op] === source || (SHARED_OPS[op]?.includes(source) ?? false);

const DIRECT_REPORTERS = new Set(["reportError", "reportHevyError"]);

/**
 * Minor 1247: every `reportError` / `reportHevyError` call in a file: by its own name, through an alias an import binds
 * to either (`import { reportError as report }`), or as a property of any receiver (`obs.reportError(…)`).
 */
function reportCalls(path: string, code: string): { call: ts.CallExpression; line: number }[] {
  const file = parseSource(path, code);
  const aliases = new Set([...importBindings(file)].filter(([, b]) => DIRECT_REPORTERS.has(b.imported)).map(([local]) => local));
  const found: { call: ts.CallExpression; line: number }[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const reads =
        (ts.isIdentifier(callee) && (DIRECT_REPORTERS.has(callee.text) || aliases.has(callee.text))) ||
        (ts.isPropertyAccessExpression(callee) && DIRECT_REPORTERS.has(callee.name.text));
      if (reads) found.push({ call: node, line: lineOf(file, node) });
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

/**
 * Minor 1065, widened by refactor 2 PR 3a §3.2 and minor 1247 (`reportCalls`): the `reportError(error, context)` and `reportHevyError(error, context)`
 * calls in one file, read with the TypeScript compiler, so a wrapped call is read whole. Every call needs options that
 * are an object literal, a literal `source` in `REPORT_SOURCES`, a literal `op` the tables agree with, and no other key
 * but a `REPORT_TAG_KEYS` one. In a `FORWARDERS` file a non-literal source, op or context is passed on (`forwarded`
 * counts them); its literals are still checked. `problems` holds `<path>:<line>: <what>` for each call that fails.
 */
function directReports(path: string, code: string): { ops: string[]; problems: string[]; forwarded: number } {
  const ops: string[] = [];
  const problems: string[] = [];
  let forwarded = 0;
  const forwards = path in FORWARDERS;
  for (const { call, line } of reportCalls(path, code)) {
    const at = `${path}:${line}`;
    const options = call.arguments[1];
    if (options === undefined || !ts.isObjectLiteralExpression(options)) {
      if (forwards && options !== undefined) forwarded += 1;
      else problems.push(`${at}: options are not an object literal`);
      continue;
    }
    let source: string | null = null;
    let op: string | null = null;
    let passedOn = false;
    let hasOp = false;
    for (const property of options.properties) {
      const key = property.name !== undefined && (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) ? property.name.text : null;
      if (key === null) {
        problems.push(`${at}: a spread or computed key`);
        continue;
      }
      const value = ts.isPropertyAssignment(property) && isLiteral(property.initializer) ? property.initializer.text : null;
      if (key === "source" || key === "op") {
        if (key === "op") hasOp = true;
        if (value === null) {
          if (forwards) passedOn = true;
          else problems.push(`${at}: ${key} is not a literal`);
        } else if (key === "source") source = value;
        else op = value;
      } else if (!(REPORT_TAG_KEYS as readonly string[]).includes(key)) problems.push(`${at}: tag ${key} is not in REPORT_TAG_KEYS`);
    }
    if (passedOn) forwarded += 1;
    if (!hasOp) problems.push(`${at}: no op`);
    if (source !== null && !(REPORT_SOURCES as readonly string[]).includes(source)) problems.push(`${at}: source ${source} is not in REPORT_SOURCES`);
    if (op !== null) ops.push(op);
    if (source !== null && op !== null && !opAgrees(source, op)) problems.push(`${at}: ${source} ${op}`);
    if (!passedOn && (source === null || op === null) && hasOp && !problems.some((p) => p.startsWith(at))) problems.push(`${at}: ${source ?? "?"} ${op ?? "?"}`);
  }
  return { ops, problems, forwarded };
}

/** Refactor 2 PR 3b §4.3: the feature reporters a `useReportedFailure` call may pass, with the source each reports under. */
const HOOK_REPORTERS: Readonly<Record<string, string>> = {
  reportRoutineUnexpected: "routines",
  reportExerciseUnexpected: "exercises",
  reportHevyReadFailure: "hevy",
  reportHevySendReadFailure: "hevy-send",
  reportMeUnexpected: "me",
};

/** Refactor 2 PR 3a §3.4: each feature reporter that takes `(op, error)`, with the source it reports under. */
const FEATURE_REPORTERS: Readonly<Record<string, string>> = {
  reportUnexpected: "workouts",
  reportRoutineUnexpected: "routines",
  reportExerciseUnexpected: "exercises",
  reportIfUnknown: "exercises",
  reportMeUnexpected: "me",
  reportAccountUnexpected: "account",
};

/**
 * The feature reporters' calls in one file: a literal op must be the table's under the reporter's source; an op passed
 * as a value (`op`, `REPORT_OP[op.kind]`) is the reporter's typed op union, counted in `typed`. The shared reporter's
 * three-argument `reportUnexpected("source", op, error)` is `reportCallsIn`'s, so it is skipped here.
 */
function featureReports(path: string, code: string): { ops: string[]; problems: string[]; typed: number } {
  const ops: string[] = [];
  const problems: string[] = [];
  let typed = 0;
  for (const { call, line } of callsNamed(path, code, Object.keys(FEATURE_REPORTERS))) {
    if (!ts.isIdentifier(call.expression)) continue;
    const name = call.expression.text;
    if (name === "reportUnexpected" && call.arguments.length !== 2) continue;
    const first = call.arguments[0];
    if (first === undefined) {
      problems.push(`${path}:${line}: ${name} with no op`);
      continue;
    }
    if (!isLiteral(first)) {
      typed += 1;
      continue;
    }
    ops.push(first.text);
    if (!opAgrees(FEATURE_REPORTERS[name]!, first.text)) problems.push(`${path}:${line}: ${FEATURE_REPORTERS[name]} ${first.text}`);
  }
  return { ops, problems, typed };
}

/** A literal string, or each branch of a conditional of literal strings (`update ? "hevy-put" : "hevy-post"`); else null. */
function literalOps(node: ts.Expression | undefined): string[] | null {
  if (node === undefined) return null;
  if (isLiteral(node)) return [node.text];
  if (ts.isConditionalExpression(node)) {
    const whenTrue = literalOps(node.whenTrue);
    const whenFalse = literalOps(node.whenFalse);
    return whenTrue && whenFalse ? [...whenTrue, ...whenFalse] : null;
  }
  return null;
}

/**
 * Refactor 2 PR 3a final review: the Hevy reporters' calls in one file. `reportHevyFailure(err, op, source?)` and
 * `reportMappingFailure(err, op, { source? })` report under `hevy` unless their call names another literal source, and
 * runSend's `deps.report(op, err)` under `hevy-send` (`useSendToHevy.ts` fixes it). Each op must be a literal (or a
 * conditional of literals) the tables agree with under that source.
 */
function hevyReports(path: string, code: string): { ops: string[]; problems: string[] } {
  const ops: string[] = [];
  const problems: string[] = [];
  for (const { call, line } of callsNamed(path, code, ["reportHevyFailure", "reportMappingFailure", "report"])) {
    const callee = call.expression;
    const at = `${path}:${line}`;
    let source = "hevy";
    let opNode: ts.Expression | undefined;
    if (ts.isIdentifier(callee) && callee.text === "reportHevyFailure") {
      opNode = call.arguments[1];
      const given = call.arguments[2];
      if (given !== undefined) {
        if (!isLiteral(given)) {
          problems.push(`${at}: source is not a literal`);
          continue;
        }
        source = given.text;
      }
    } else if (ts.isIdentifier(callee) && callee.text === "reportMappingFailure") {
      opNode = call.arguments[1];
      const options = call.arguments[2];
      if (options !== undefined && ts.isObjectLiteralExpression(options)) {
        for (const property of options.properties) {
          if (!ts.isPropertyAssignment(property) || !ts.isIdentifier(property.name) || property.name.text !== "source") continue;
          if (!isLiteral(property.initializer)) problems.push(`${at}: source is not a literal`);
          else source = property.initializer.text;
        }
      } else if (options !== undefined) problems.push(`${at}: options are not an object literal`);
    } else if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && callee.expression.text === "deps") {
      source = "hevy-send";
      opNode = call.arguments[0];
    } else continue;
    const named = literalOps(opNode);
    if (named === null) {
      problems.push(`${at}: op is not a literal`);
      continue;
    }
    for (const op of named) {
      ops.push(op);
      if (!opAgrees(source, op)) problems.push(`${at}: ${source} ${op}`);
    }
  }
  return { ops, problems };
}

interface ReportCall {
  path: string;
  line: number;
  /** The hook's fourth argument, the feature reporter it reports through (refactor 2 PR 3b §4.3); absent for the rest. */
  reporter?: string;
  source: string;
  op: string;
}

/** The 1-based line `index` falls on in `text`. */
const lineAt = (text: string, index: number) => text.slice(0, index).split("\n").length;

/**
 * The generic reporter's or the report hook's calls in one file: `read` holds each call whose source (and op) the scan
 * could read, and `unread` names every other call site, `<path>:<line>: <the call's first line>` (minor 888), so a call
 * the pattern can't read fails the case with its place instead of a count.
 */
function reportCallsIn(path: string, text: string, kind: "reporter" | "hook"): { read: ReportCall[]; unread: string[] } {
  const site = kind === "reporter" ? /\breportUnexpected\(/g : /\buseReportedFailure\(/g;
  const call =
    kind === "reporter"
      ? /\breportUnexpected\(\s*"([a-z]+)",\s*("[a-z-]+"),/g
      : /\buseReportedFailure\(\s*(?:[\w.]+|\{ \w+ \}),\s*"([a-z-]+)",\s*("[a-z-]+")\s*(?:,\s*(\w+)\s*)?,?\s*\)/g;
  const read = [...text.matchAll(call)].map((m) => ({
    path,
    line: lineAt(text, m.index),
    source: m[1]!,
    op: m[2]!,
    ...(m[3] === undefined ? {} : { reporter: m[3] }),
  }));
  const starts = new Set([...text.matchAll(call)].map((m) => m.index));
  const unread = [...text.matchAll(site)]
    .filter((m) => !starts.has(m.index))
    .map((m) => {
      const end = text.indexOf("\n", m.index);
      return `${path}:${lineAt(text, m.index)}: ${text.slice(m.index, end === -1 ? undefined : end).trim()}`;
    });
  return { read, unread };
}

describe("refactor PRs 5 and 6a — each feature reports under its own source (minor 823's tags, unchanged)", () => {
  const importing = (module: string) =>
    sources.filter((s) => !s.path.startsWith("observability/") && new RegExp(`from "(?:\\.\\./)+observability/${module}"`).test(s.text));
  const reporterUsers = importing("reportUnexpected");
  const hookUsers = importing("useReportedFailure");

  it("every call of the generic reporter and the report hook names a literal source the table agrees with", () => {
    const results = [
      ...reporterUsers.map((s) => reportCallsIn(s.path, s.text, "reporter")),
      ...hookUsers.map((s) => reportCallsIn(s.path, s.text, "hook")),
    ];
    const calls = results.flatMap((r) => r.read);
    const unread = results.flatMap((r) => r.unread);
    // Refactor 2 PR 3a §3.4: exercises' mutations and routines dialog now go through their own reporter (featureReports).
    expect(calls.length).toBeGreaterThanOrEqual(10);
    // Every call was read: one with a non-literal source (or op, for the hook) is named here.
    expect(unread, "calls the scan counted but could not read").toEqual([]);
    for (const { path, source, op, reporter } of calls) {
      expect(opAgrees(source, op.slice(1, -1)), `${path} ${source} ${op}`).toBe(true);
      // Refactor 2 PR 3b §4.3: a hook call that passes a feature reporter names that reporter's own source.
      if (reporter !== undefined) expect(HOOK_REPORTERS[reporter], `${path} ${reporter}`).toBe(source);
    }
  });

  it("refactor 2 PR 3b §4.3: the hook's reporter argument is read, and its source checked", () => {
    expect(reportCallsIn("x.ts", 'useReportedFailure({ error }, "routines", "load-routine", reportRoutineUnexpected);', "hook").read).toEqual([
      { path: "x.ts", line: 1, source: "routines", op: '"load-routine"', reporter: "reportRoutineUnexpected" },
    ]);
    expect(HOOK_REPORTERS.reportRoutineUnexpected).toBe("routines");
  });

  it("refactor 2 PR 3a final review: a generic reporter call whose op isn't a literal is named, whatever its source", () => {
    expect(reportCallsIn("x.ts", 'reportUnexpected("exercises", op, error);', "reporter")).toEqual({
      read: [],
      unread: ['x.ts:1: reportUnexpected("exercises", op, error);'],
    });
  });

  it("the exercise mutations' ops are exercise ops", () => {
    const text = sources.find((s) => s.path === "features/exercises/useExerciseMutations.ts")!.text;
    const ops = [...text.matchAll(/reportIfUnknown\("([a-z-]+)"\)/g)].map((m) => m[1]!);
    expect(ops.sort()).toEqual(["delete-exercise", "fork-exercise", "update-exercise"]);
    for (const op of ops) expect(SOURCE_OF_OP[op]).toBe("exercises");
  });

  it("no feature but workouts uses the workouts reporter", () => {
    const users = sources
      .filter((s) => /from "(?:\.\.\/)+workouts\/reportUnexpected"|from "\.\/reportUnexpected"/.test(s.text))
      .map((s) => s.path)
      .filter((p) => !p.startsWith("features/workouts/") && !p.startsWith("observability/"));
    expect(users).toEqual([]);
  });
});

describe("minor 888 — a wrapped call is read, and an unread one is named", () => {
  it("minor 888: a hook call Prettier wraps, with a trailing comma, is read", () => {
    const sample = 'useReportedFailure(\n  query.error,\n  "workouts",\n  "load-workout",\n);\n';
    expect(reportCallsIn("x.tsx", sample, "hook")).toEqual({
      read: [{ path: "x.tsx", line: 1, source: "workouts", op: '"load-workout"' }],
      unread: [],
    });
  });

  it("minor 888: a call it can't read is named with its line", () => {
    const sample = 'const a = 1;\nuseReportedFailure(error, source, "load-workout");\n';
    expect(reportCallsIn("x.tsx", sample, "hook").unread).toEqual(['x.tsx:2: useReportedFailure(error, source, "load-workout");']);
  });
});

describe("refactor 2 PR 3a §3.2 — every report call names a known source and an op the tables agree with", () => {
  it("every reportError and reportHevyError call in src agrees with the tables", () => {
    const results = sources.map((s) => ({ path: s.path, ...directReports(s.path, s.text) }));
    expect(results.flatMap((r) => r.problems)).toEqual([]);
    // Something from each corner was read, so a moved file can't make this pass on nothing.
    const ops = new Set(results.flatMap((r) => r.ops));
    for (const op of ["boundary-root", "after-log", "read", "apply-synced", "unknown-record-type", "file"]) expect(ops, op).toContain(op);
  });

  it("every FORWARDERS file passes on exactly the calls its entry counts (none stale, none new and unread)", () => {
    const counted = Object.fromEntries(
      Object.keys(FORWARDERS).map((path) => {
        const file = sources.find((s) => s.path === path);
        return [path, file === undefined ? 0 : directReports(path, file.text).forwarded];
      }),
    );
    expect(counted).toEqual(Object.fromEntries(Object.entries(FORWARDERS).map(([path, { passes }]) => [path, passes])));
  });

  it("every op in the tables is named by some call or reporter", () => {
    const text = sources.map((s) => s.text).join("\n");
    const unused = [...Object.keys(SOURCE_OF_OP), ...Object.keys(SHARED_OPS)].filter((op) => !text.includes(`"${op}"`));
    expect(unused).toEqual([]);
  });

  it("minor 1065: a wrapped call whose op isn't in the table is found", () => {
    const { problems } = directReports("x.ts", 'reportError(error, {\n  source: "workouts",\n  op: "new-op",\n});');
    expect(problems).toEqual(["x.ts:1: workouts new-op"]);
  });

  it("review focus 5: a context built in a variable is named with its place", () => {
    expect(directReports("x.ts", 'const tags = { source: "app", op: "boundary-root" };\nreportError(e, tags);').problems).toEqual([
      "x.ts:2: options are not an object literal",
    ]);
  });

  it("an op or source that isn't a literal, or a source the table disagrees with, is found", () => {
    expect(directReports("x.ts", 'reportError(e, { source: "workouts", op });').problems).toEqual(["x.ts:1: op is not a literal"]);
    expect(directReports("x.ts", 'reportError(e, { source, op: "regroup" });').problems).toEqual(["x.ts:1: source is not a literal"]);
    expect(directReports("x.ts", 'reportError(e, { source: "history", op: "load-workout" });').problems).toEqual(["x.ts:1: history load-workout"]);
  });

  it("a call with no op, an unknown source or an unknown tag is found", () => {
    expect(directReports("x.ts", 'reportError(e, { source: "workout-storage" });').problems).toEqual(["x.ts:1: no op"]);
    expect(directReports("x.ts", 'reportError(e, { source: "nowhere", op: "read" });').problems).toContain("x.ts:1: source nowhere is not in REPORT_SOURCES");
    expect(directReports("x.ts", 'reportError(e, { source: "app", op: "boundary-root", userId: "u" });').problems).toEqual([
      "x.ts:1: tag userId is not in REPORT_TAG_KEYS",
    ]);
  });

  it("refactor 2 PR 3a §3.4: the retired stand-in's screen and thrown tags are refused (the thrown type is the description's)", () => {
    expect(directReports("x.ts", 'reportError(e, { source: "hevy", op: "file", screen: "hevy", thrown: "Error" });').problems).toEqual([
      "x.ts:1: tag screen is not in REPORT_TAG_KEYS",
      "x.ts:1: tag thrown is not in REPORT_TAG_KEYS",
    ]);
  });

  it("a shared op passes under each of its sources and no other", () => {
    expect(directReports("x.ts", 'reportError(e, { source: "catalog-storage", op: "remove" });').problems).toEqual([]);
    expect(directReports("x.ts", 'reportError(e, { source: "history", op: "read" });').problems).toEqual(["x.ts:1: history read"]);
  });

  it("in a FORWARDERS file a passed-on op is counted, and its literal source is still checked", () => {
    const path = "observability/makeReporter.ts";
    expect(directReports(path, 'reportError(error, { source: "workouts", op });')).toEqual({ ops: [], problems: [], forwarded: 1 });
    expect(directReports(path, 'reportError(error, { source: "nowhere", op });').problems).toEqual([`${path}:1: source nowhere is not in REPORT_SOURCES`]);
  });
});

describe("minor 1247 — a namespaced or aliased report call is read", () => {
  it("minor 1247: an aliased import's call is read", () => {
    const code = 'import { reportError as report } from "../observability/reportError";\nreport(e, { source: "workouts", op: "new-op" });';
    expect(directReports("x.ts", code).problems).toEqual(["x.ts:2: workouts new-op"]);
  });

  it("minor 1247: a namespaced call is read", () => {
    const code = 'import * as obs from "../observability/reportError";\nobs.reportError(e, { source: "workouts", op: "new-op" });';
    expect(directReports("x.ts", code).problems).toEqual(["x.ts:2: workouts new-op"]);
  });

  it("minor 1247 (read since PR 3a): a quoted op key is read, and a spread is named", () => {
    expect(directReports("x.ts", 'reportError(e, { source: "app", "op": "boundary-root" });').problems).toEqual([]);
    expect(directReports("x.ts", "reportError(e, { ...tags });").problems).toEqual(["x.ts:1: a spread or computed key", "x.ts:1: no op"]);
  });
});

describe("refactor 2 PR 3a final review — the Hevy reporters' ops are read too", () => {
  it("every reportHevyFailure, reportMappingFailure and runSend report names an op its source owns", () => {
    const results = sources.map((s) => hevyReports(s.path, s.text));
    expect(results.flatMap((r) => r.problems)).toEqual([]);
    const ops = new Set(results.flatMap((r) => r.ops));
    for (const op of ["verify", "mapping-patch", "check-template", "begin", "hevy-put", "hevy-post", "release"]) expect(ops, op).toContain(op);
  });

  it("an op that isn't a literal, or one its source doesn't own, is found", () => {
    expect(hevyReports("x.ts", "reportHevyFailure(err, op);").problems).toEqual(["x.ts:1: op is not a literal"]);
    expect(hevyReports("x.ts", 'reportMappingFailure(err, "verify", { source: "hevy-send" });').problems).toEqual(["x.ts:1: hevy-send verify"]);
    expect(hevyReports("x.ts", 'reportHevyFailure(err, "begin");').problems).toEqual(["x.ts:1: hevy begin"]);
    expect(hevyReports("x.ts", 'deps.report(update ? "hevy-put" : "verify", err);').problems).toEqual(["x.ts:1: hevy-send verify"]);
  });
});

describe("refactor 2 PR 3a §3.4 — the feature reporters' calls are read too", () => {
  it("every literal op a workouts, routines or exercises reporter call names is its source's", () => {
    const results = sources.map((s) => featureReports(s.path, s.text));
    expect(results.flatMap((r) => r.problems)).toEqual([]);
    const ops = new Set(results.flatMap((r) => r.ops));
    // Refactor 2 PR 3b §4.3: `load-exercise-routines` now reports through the hook, whose calls `reportCallsIn` reads.
    for (const op of ["create-set", "save-routine", "update-exercise"]) expect(ops, op).toContain(op);
    expect(results.reduce((n, r) => n + r.typed, 0)).toBeGreaterThan(0);
  });

  it("an op under the wrong reporter is found; the shared reporter's three-argument call is left to reportCallsIn", () => {
    expect(featureReports("x.ts", 'reportRoutineUnexpected("create-set", error);').problems).toEqual(["x.ts:1: routines create-set"]);
    expect(featureReports("x.ts", 'reportUnexpected("history", "load-history", error);')).toEqual({ ops: [], problems: [], typed: 0 });
    expect(featureReports("x.ts", 'reportUnexpected(op, error);')).toEqual({ ops: [], problems: [], typed: 1 });
  });
});

describe("refactor 2 PR 3a §6 — every reporter stays quiet for this app's 5xx", () => {
  it.each([
    ["the shared reporter", (e: unknown) => reportUnexpected("history", "load-history", e)],
    ["the workouts reporter", (e: unknown) => reportWorkoutUnexpected("create-set", e)],
    ["the routines reporter", (e: unknown) => reportRoutineUnexpected("save-routine", e)],
    ["the exercises reporter", (e: unknown) => reportExerciseUnexpected("update-exercise", e)],
  ])("%s, for a 500 and a 503", (_label, report) => {
    report(api(500));
    report(api(503));
    expect(observability.reportError).not.toHaveBeenCalled();
    // The same reporter still speaks for what nobody predicted, so the quiet above is the rule, not a dead reporter.
    report(new TypeError("boom"));
    expect(observability.reportError).toHaveBeenCalledTimes(1);
  });
});

describe("refactor 2 PR 3b-1 final review — each reporter the scan lists reports under the source it is listed with", () => {
  // The tables are written by hand; this holds them to the reporters, so a changed `makeReporter` source fails here.
  // `reportIfUnknown` is a local wrapper of `reportExerciseUnexpected` (its own row reads that).
  const REPORTERS: Readonly<Record<string, (op: string, error: unknown) => void>> = {
    reportUnexpected: reportWorkoutUnexpected as (op: string, error: unknown) => void,
    reportRoutineUnexpected: reportRoutineUnexpected as (op: string, error: unknown) => void,
    reportExerciseUnexpected: reportExerciseUnexpected as (op: string, error: unknown) => void,
    reportIfUnknown: reportExerciseUnexpected as (op: string, error: unknown) => void,
    reportHevyReadFailure: reportHevyReadFailure as (op: string, error: unknown) => void,
    reportHevySendReadFailure: reportHevySendReadFailure as (op: string, error: unknown) => void,
    reportMeUnexpected: reportMeUnexpected as (op: string, error: unknown) => void,
    reportAccountUnexpected: reportAccountUnexpected as (op: string, error: unknown) => void,
  };

  it.each(Object.entries({ ...FEATURE_REPORTERS, ...HOOK_REPORTERS }))("%s reports under %s", (name, source) => {
    const report = REPORTERS[name];
    expect(report, `${name} has no row here`).toBeDefined();
    report!("an-op", new TypeError("boom")); // a fresh object: the Hevy reporters report each object once
    expect(observability.reportError.mock.calls.map(([, c]) => (c as { source: string }).source)).toEqual([source]);
  });
});
