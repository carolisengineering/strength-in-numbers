import { format } from "node:util";

import { afterAll, afterEach, beforeEach } from "vitest";

/**
 * Refactor 2 PR 8c: a test fails when the code it runs logs a `console.error` nobody expected.
 *
 * What it can't do: an error is charged to the test running when it is logged, so one from an earlier test's unfinished
 * work blames the test after it (only an error between tests is charged to the file). It sees nothing while a test's own
 * spy is in place. And when it fails a test, Vitest skips any cleanup function that test's `beforeEach` returned.
 *
 * The same text lives in four places, because the packages can't share test code; change them together:
 * `packages/core/test/console-guard.ts`, `apps/api/test/helpers/console-guard.ts`, `tools/loadtest/test/console-guard.ts`
 * and `apps/web/src/test/consoleGuard.ts`.
 */

/** A message every test may log: the exact start of its first line, and why it can't be avoided. */
export interface AllowedError {
  prefix: string;
  reason: string;
}

export interface ConsoleGuard {
  start(): void;
  /** Throws if the test logged an error nobody expected, or an expected one never came. */
  end(): void;
  /** Throws if anything was logged outside a test: by a hook, at module scope, or by work that outlived its test. */
  finish(): void;
  expectError(match: string | RegExp): void;
}

/** What a reader sees first: the first line with text on it, with format strings (React's style) filled in. */
function firstLine(args: readonly unknown[]): string {
  const [head] = args;
  const text = head instanceof Error ? `${head.name}: ${head.message}` : format(...args);
  return (text.split("\n").find((line) => line.trim() !== "") ?? "").trim();
}

const matches = (line: string, match: string | RegExp) => (typeof match === "string" ? line.includes(match) : match.test(line));
const listed = (title: string, items: readonly unknown[]) => (items.length === 0 ? [] : [`${title}:\n${items.map((item) => `  - ${String(item)}`).join("\n")}`]);

/** The guard over one console. Tests use it on a console of their own; a setup file calls `installConsoleGuard`. */
export function createConsoleGuard(target: { error: (...args: unknown[]) => void }, allow: readonly AllowedError[]): ConsoleGuard {
  const print = target.error;
  const outside: string[] = [];
  let test: { expected: (string | RegExp)[]; unexpected: string[] } | null = null;

  const guarded = (...args: unknown[]): void => {
    // A test's own spy is in place and has called through: the spy's test decides what is expected.
    if (target.error !== guarded) return print.apply(target, args);
    const line = firstLine(args);
    const found = test?.expected.findIndex((match) => matches(line, match)) ?? -1;
    if (found >= 0) {
      test!.expected.splice(found, 1);
      return;
    }
    print.apply(target, args);
    if (allow.some(({ prefix }) => line.startsWith(prefix))) return;
    (test?.unexpected ?? outside).push(line);
  };
  target.error = guarded;

  return {
    start() {
      test = { expected: [], unexpected: [] };
    },
    end() {
      const ended = test;
      test = null;
      const problems = [
        ...listed("unexpected console.error (expect it with expectConsoleError, or fix what logs it: this test, or an earlier test's unfinished work)", ended?.unexpected ?? []),
        ...listed("expected console.error never came", ended?.expected ?? []),
      ];
      if (problems.length > 0) throw new Error(problems.join("\n"));
    },
    finish() {
      const problems = listed("console.error outside a test (a hook, module scope, or work that outlived its test)", outside.splice(0));
      if (problems.length > 0) throw new Error(problems.join("\n"));
    },
    expectError(match) {
      if (test === null) throw new Error("expectConsoleError: call it inside a test");
      test.expected.push(match);
    },
  };
}

let installed: ConsoleGuard | null = null;

/**
 * Call once from a setup file, before its other hooks: Vitest runs `afterEach` hooks last to first, so an error logged
 * while a test is torn down is still charged to that test.
 */
export function installConsoleGuard({ allow }: { allow: readonly AllowedError[] }): void {
  const guard = createConsoleGuard(console, allow);
  installed = guard;
  beforeEach(() => guard.start());
  afterEach(() => guard.end());
  afterAll(() => guard.finish());
}

/**
 * The next `console.error` whose first line contains (or matches) `match` is expected: it isn't printed, and the test
 * fails if it never comes. Call it inside the test, before the code that logs.
 */
export function expectConsoleError(match: string | RegExp): void {
  if (installed === null) throw new Error("expectConsoleError: no setup file installed the console guard");
  installed.expectError(match);
}
