import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { describe, expect, it } from "vitest";

// @ts-expect-error — a plain .mjs build script with no types
import { compareRuns, listFiles, normalizeReport, parseCompareArgs, supportsFixedClock, writeCompareReport } from "../../scripts/screens/compareRuns.mjs";

// #459: screens:compare byte-compares two runs and lists only the files that differ.
const runDir = (files: Record<string, string>) => {
  const dir = mkdtempSync(join(tmpdir(), "sin-compare-"));
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
  return dir;
};

describe("#459 — comparing two runs", () => {
  it("compareRuns counts same files and lists differing and one-sided ones", () => {
    const base = runDir({ "a.png": "1", "b.png": "2", "only-base.json": "x" });
    const head = runDir({ "a.png": "1", "b.png": "3", "only-head.png": "y" });
    expect(compareRuns(base, head)).toEqual({ same: 1, differ: ["b.png"], onlyBase: ["only-base.json"], onlyHead: ["only-head.png"] });
  });

  it("files in subfolders compare by relative path", () => {
    const base = runDir({ "light/mobile/01.png": "1" });
    const head = runDir({ "light/mobile/01.png": "1" });
    expect(compareRuns(base, head)).toEqual({ same: 1, differ: [], onlyBase: [], onlyHead: [] });
  });

  it("_report.json differing only by the server's port compares equal", () => {
    const base = runDir({ "_report.json": '{"base":"http://localhost:5287"}' });
    const head = runDir({ "_report.json": '{"base":"http://localhost:61234"}' });
    expect(compareRuns(base, head)).toEqual({ same: 1, differ: [], onlyBase: [], onlyHead: [] });
  });

  it("normalizeReport replaces every localhost port", () => {
    expect(normalizeReport("http://localhost:5287/a http://localhost:9/b")).toBe("http://localhost:PORT/a http://localhost:PORT/b");
  });

  it("meta.json at the root is not a run file", () => {
    expect(listFiles(runDir({ "meta.json": "{}", "x.png": "1" }))).toEqual(["x.png"]);
  });

  it("Vite's dependency cache in .screens is not a run file", () => {
    expect(listFiles(runDir({ ".vite-cache/deps/_metadata.json": "{}", "light/x.png": "1" }))).toEqual(["light/x.png"]);
  });

  it("writeCompareReport writes the counts and both copies of a differing file", () => {
    const base = runDir({ "b.png": "2" });
    const head = runDir({ "b.png": "3" });
    const out = runDir({ "stale.txt": "old" });
    writeCompareReport(out, compareRuns(base, head), base, head, ["base: main"]);
    const report = readFileSync(join(out, "report.txt"), "utf8");
    expect(report).toContain("base: main");
    expect(report).toContain("differ: 1");
    expect(report).toContain("b.png");
    expect(readFileSync(join(out, "b.base.png"), "utf8")).toBe("2");
    expect(readFileSync(join(out, "b.head.png"), "utf8")).toBe("3");
    expect(listFiles(out)).not.toContain("stale.txt");
  });
});

describe("#459 — the command's inputs", () => {
  it("supportsFixedClock", () => {
    expect(supportsFixedClock("export const FIXED_NOW = 1;")).toBe(true);
    expect(supportsFixedClock("const NOW = Date.now();")).toBe(false);
  });

  it("parseCompareArgs", () => {
    expect(parseCompareArgs(["main"])).toEqual({ base: "main", head: null, noCache: false, prune: false });
    expect(parseCompareArgs(["main", "--head", "abc", "--no-cache"])).toEqual({ base: "main", head: "abc", noCache: true, prune: false });
    expect(parseCompareArgs(["--prune"])).toEqual({ base: null, head: null, noCache: false, prune: true });
    const usage = "usage: screens:compare <base-ref> [--head <ref>] [--no-cache] | --prune";
    expect(() => parseCompareArgs([])).toThrow(usage);
    expect(() => parseCompareArgs(["main", "--bogus"])).toThrow(usage);
    expect(() => parseCompareArgs(["main", "--head"])).toThrow(usage);
  });
});
