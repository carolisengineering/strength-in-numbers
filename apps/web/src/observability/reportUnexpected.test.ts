import { readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { ApiError } from "../api/problem";
import { observability } from "../test/observabilityStub";
import { filesUnder } from "../test/sourceScan";
import { reportUnexpected } from "./reportUnexpected";

const api = (status: number, slug = "about:blank") =>
  new ApiError({
    status,
    type: slug === "about:blank" ? slug : `https://strengthinnumbers.app/problems/${slug}`,
    title: "t",
    requestId: "req-1",
  });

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
// that owns its operation.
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
};

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..");
const sources = filesUnder(SRC, /\.tsx?$/)
  .filter((p) => !/\.test\.tsx?$/.test(p) && !p.includes(`${join("src", "test")}/`))
  .map((p) => ({ path: relative(SRC, p), text: readFileSync(p, "utf8") }));

interface ReportCall {
  path: string;
  line: number;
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
      ? /\breportUnexpected\(\s*"([a-z]+)",\s*("[a-z-]+"|\w+),/g
      : /\buseReportedFailure\(\s*[\w.]+,\s*"([a-z]+)",\s*("[a-z-]+")\s*,?\s*\)/g;
  const read = [...text.matchAll(call)].map((m) => ({ path, line: lineAt(text, m.index), source: m[1]!, op: m[2]! }));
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
    expect(calls.length).toBeGreaterThanOrEqual(12);
    // Every call was read: one with a non-literal source (or op, for the hook) is named here.
    expect(unread, "calls the scan counted but could not read").toEqual([]);
    for (const { path, source, op } of calls) {
      if (op.startsWith('"')) expect(SOURCE_OF_OP[op.slice(1, -1)], `${path} ${op}`).toBe(source);
      else expect(source, `${path} ${op}`).toBe("exercises");
    }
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
