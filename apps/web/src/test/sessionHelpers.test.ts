import { readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DOUBLE_TAP_MS } from "../features/workouts/logAction";
import { restBetweenSets } from "./sessionHelpers";
import { filesUnder } from "./sourceScan";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..");
const rel = (path: string) => relative(SRC, path).split("\\").join("/");

/** Minor 804: a synchronous read of the delete dialog, wrapped over several lines or not. */
const SYNC_DELETE_READ = /\bgetByRole\(\s*["']dialog["']\s*,\s*\{\s*name:\s*["']Delete this workout\?["']/g;

/** Each `file:line` where `text` reads the delete dialog synchronously. */
function syncDeleteReads(file: string, text: string): string[] {
  return [...text.matchAll(SYNC_DELETE_READ)].map((m) => `${file}:${text.slice(0, m.index).split("\n").length}`);
}

/** Minor 1253: a file that waits for the delete dialog sets a test limit longer than its waits (`src/test/slowWaits.ts`). */
const SETS_SLOW_LIMIT = /vi\.setConfig\(\{\s*testTimeout:\s*(?:SLOW_TEST_LIMIT_MS|slowTestLimit\(\d+\))\s*\}\)|\bSLOW_RUNNER_LIMIT_MS\b/;
const CALLS_DELETE_DIALOG = /\bfindDeleteDialog\(/;

/** Whether a test file that waits for the delete dialog leaves Vitest's default 5 s limit in place. */
const missesSlowLimit = (text: string): boolean => CALLS_DELETE_DIALOG.test(text) && !SETS_SLOW_LIMIT.test(text);

afterEach(() => {
  vi.useRealTimers();
});

describe("Minor 237 — restBetweenSets clears the double-tap window", () => {
  it("with Date faked (frozen), it moves the clock past DOUBLE_TAP_MS itself", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const before = Date.now();
    await restBetweenSets();
    expect(Date.now() - before).toBeGreaterThanOrEqual(DOUBLE_TAP_MS);
  });

  it("with setTimeout faked too (the default fake timers), it still finishes and moves the clock", async () => {
    vi.useFakeTimers();
    const before = Date.now();
    await restBetweenSets();
    expect(Date.now() - before).toBeGreaterThanOrEqual(DOUBLE_TAP_MS);
  }, 2_000);

  it("with real timers, it just waits about 650 ms", async () => {
    const before = Date.now();
    await restBetweenSets();
    expect(vi.isFakeTimers()).toBe(false);
    expect(Date.now() - before).toBeGreaterThanOrEqual(600);
  });
});

describe("minor 804 — every test waits for the delete dialog", () => {
  it('minor 804: no test reads "Delete this workout?" synchronously', () => {
    const offenders = filesUnder(SRC, /\.test\.tsx?$/).flatMap((path) => syncDeleteReads(rel(path), readFileSync(path, "utf8")));
    expect(offenders).toEqual([]);
  });

  it("Review Focus 2: the scan flags a wrapped read, and never a find or a query", () => {
    // Built from parts, so this file's own text holds no read the scan would flag.
    const read = (verb: string, open = "(", between = " ") => `screen.${verb}ByRole${open}"dialog",${between}{ name: "Delete this workout?" })`;
    expect(syncDeleteReads("a", read("get"))).toEqual(["a:1"]);
    expect(syncDeleteReads("b", `const dialog = screen.${"get"}ByRole(\n      "dialog",\n      { name: "Delete this workout?" },\n    );`)).toEqual(["b:1"]);
    expect(syncDeleteReads("c", `\n\n${read("get", "(\n  ", "\n  ")}`)).toEqual(["c:3"]);
    expect(syncDeleteReads("d", read("find"))).toEqual([]);
    expect(syncDeleteReads("e", read("query"))).toEqual([]);
  });
});

describe("minor 1253, final review — a file that waits for the delete dialog sets its own limit", () => {
  it("minor 1253: every test file that calls findDeleteDialog sets a slow-wait test limit", () => {
    const offenders = filesUnder(SRC, /\.test\.tsx?$/)
      .filter((path) => missesSlowLimit(readFileSync(path, "utf8")))
      .map(rel);
    expect(offenders).toEqual([]);
  });

  it("minor 1253: the check flags a call with no limit, and passes either limit form", () => {
    // Built from parts, so this file's own text holds no call the scan would read.
    const call = `await ${"findDeleteDialog"}();`;
    expect(missesSlowLimit(call)).toBe(true);
    expect(missesSlowLimit(`vi.setConfig({ testTimeout: SLOW_TEST_LIMIT_MS });\n${call}`)).toBe(false);
    expect(missesSlowLimit(`vi.setConfig({ testTimeout: slowTestLimit(3) });\n${call}`)).toBe(false);
    expect(missesSlowLimit(`it("x", async () => { ${call} }, SLOW_RUNNER_LIMIT_MS);`)).toBe(false);
    expect(missesSlowLimit("vi.setConfig({ testTimeout: 5000 });")).toBe(false);
  });
});
