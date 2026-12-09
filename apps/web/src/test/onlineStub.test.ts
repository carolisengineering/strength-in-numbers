import { readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { onlineManager } from "@tanstack/react-query";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

import { stubOnline } from "./onlineStub";
import { filesUnder, stripTsComments } from "./sourceScan";

// Registered before the stub, as a file's own afterEach is: after hooks run as a stack, so this one runs after the
// stub's reset and sees the browser back online.
const seenByOwnAfterEach: boolean[] = [];
afterEach(() => {
  seenByOwnAfterEach.push(navigator.onLine);
});

const online = stubOnline();

describe("stubOnline", () => {
  it("set(false) makes navigator.onLine false, set(true) true again", () => {
    expect(navigator.onLine).toBe(true);
    online.set(false);
    expect(navigator.onLine).toBe(false);
    online.set(true);
    expect(navigator.onLine).toBe(true);
  });

  it("a test that goes offline…", () => {
    online.set(false);
    onlineManager.setOnline(false);
    expect(navigator.onLine).toBe(false);
  });

  it("…leaves the next test online, for the browser and for TanStack", () => {
    expect(navigator.onLine).toBe(true);
    expect(onlineManager.isOnline()).toBe(true);
  });

  it("minor 947: a test that restores every mock…", () => {
    vi.restoreAllMocks();
  });

  it("minor 947: …leaves the stub working in the next test", () => {
    online.set(false);
    expect(navigator.onLine).toBe(false);
  });

  afterAll(() => {
    // The file's own afterEach, registered first, always ran after the stub's reset. A shuffled run can put the
    // other describe's tests first, so the count is a floor (minor 947).
    expect(seenByOwnAfterEach.every((seen) => seen)).toBe(true);
    expect(seenByOwnAfterEach.length).toBeGreaterThanOrEqual(5);
  });
});

/** Why a file's `stubOnline()` call is in the wrong place, or `null`. */
function orderProblem(source: string): string | null {
  const text = stripTsComments(source);
  const call = text.indexOf("stubOnline(");
  const ownAfter = /^afterEach\(/m.exec(text);
  if (ownAfter !== null && ownAfter.index > call) return "called before the file's first top-level afterEach";
  const offline = text.search(/\b(?:set|setOnline)\(false\)/);
  if (offline !== -1 && offline < call) return "goes offline before the call";
  return null;
}

describe("minor 947 — every caller calls stubOnline after its own afterEach", () => {
  it("minor 947: the order rule", () => {
    expect(orderProblem("afterEach(() => cleanupApp());\nconst online = stubOnline();")).toBeNull();
    expect(orderProblem("const online = stubOnline();\nafterEach(() => cleanupApp());")).toBe("called before the file's first top-level afterEach");
    expect(
      orderProblem("beforeEach(() => onlineManager.setOnline(false));\nafterEach(() => cleanupApp());\nconst online = stubOnline();"),
    ).toBe("goes offline before the call");
  });

  it("minor 947: every caller in src follows it", () => {
    const src = join(dirname(fileURLToPath(import.meta.url)), "..");
    const callers = filesUnder(src, /\.test\.tsx?$/)
      .filter((path) => relative(src, path) !== "test/onlineStub.test.ts")
      .map((path) => ({ path: relative(src, path), source: readFileSync(path, "utf8") }))
      .filter(({ source }) => source.includes("stubOnline("));
    expect(callers.length).toBeGreaterThanOrEqual(28);
    const problems = callers.flatMap(({ path, source }) => {
      const problem = orderProblem(source);
      return problem === null ? [] : [`${path}: ${problem}`];
    });
    expect(problems).toEqual([]);
  });
});
