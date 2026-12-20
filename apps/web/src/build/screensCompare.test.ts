import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

// @ts-expect-error — a plain .mjs build script with no types
import { compareRuns, failureText, fileAtCommit, gitShow, listFiles, normalizeReport, parseCompareArgs, runReason, supportsFixedClock, writeCompareReport } from "../../scripts/screens/compareRuns.mjs";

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

const PAUSE = "await ctx.clock.pauseAt(D.FIXED_NOW);";
const SCREENS_DIR = join(dirname(fileURLToPath(import.meta.url)), "../../scripts/screens");

describe("minors 1039, 1044 — a comparable harness", () => {
  it("minor 1044: the fixed clock needs the paused page clock too", () => {
    expect(supportsFixedClock({ data: "export const FIXED_NOW = 1;", capture: "" })).toBe(false);
    expect(supportsFixedClock({ data: "export const FIXED_NOW = 1;", capture: PAUSE })).toBe(true);
    expect(supportsFixedClock({ data: "const NOW = Date.now();", capture: PAUSE })).toBe(false);
  });

  it("minor 1044: today's data.mjs and capture.mjs are comparable", () => {
    const data = readFileSync(join(SCREENS_DIR, "data.mjs"), "utf8");
    const capture = readFileSync(join(SCREENS_DIR, "capture.mjs"), "utf8");
    expect(supportsFixedClock({ data, capture })).toBe(true);
  });
});

describe("minor 1182 — a commit's harness file", () => {
  const thrower = (error: unknown) => () => {
    throw error;
  };

  it("minor 1182: git's own 'not in this commit' answer means the file is missing", () => {
    const repoRoot = execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: SCREENS_DIR, encoding: "utf8" }).trim();
    const show = () => execFileSync("git", ["show", "HEAD:apps/web/scripts/screens/no-such.mjs"], { cwd: repoRoot, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    expect(fileAtCommit(show)).toBe("");
    expect(fileAtCommit(thrower(Object.assign(new Error("Command failed"), { stderr: "fatal: path 'x' exists on disk, but not in 'abc123'\n" })))).toBe("");
  });

  it("minor 1182: any other failure is thrown, so a cut-off read never looks like a missing file", () => {
    const tooBig = Object.assign(new Error("spawnSync git ENOBUFS"), { code: "ENOBUFS" });
    expect(() => fileAtCommit(thrower(tooBig))).toThrow(tooBig);
    expect(() => fileAtCommit(thrower(Object.assign(new Error("Command failed"), { stderr: "fatal: not a git repository" })))).toThrow("Command failed");
    expect(fileAtCommit(() => "text")).toBe("text");
  });

  it("minor 1343 — git show runs in the C locale, so a missing file reads as missing in any language", () => {
    let seen: { args: string[]; options: { cwd?: string; env?: NodeJS.ProcessEnv; maxBuffer?: number } } | undefined;
    const fakeRun = (_cmd: string, args: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv; maxBuffer?: number }) => {
      seen = { args, options };
      return "ok\n";
    };
    expect(gitShow("/repo", "abc:x", fakeRun)).toBe("ok");
    expect(seen?.args).toEqual(["show", "abc:x"]);
    expect(seen?.options.cwd).toBe("/repo");
    expect(seen?.options.env?.["LC_ALL"]).toBe("C");
    expect(seen?.options.maxBuffer).toBe(64 * 1024 ** 2);
  });
});

describe("minor 1040 — why a run failed", () => {
  it("minor 1040: runReason maps a run's exit status", () => {
    expect(runReason(0)).toBeNull();
    expect(runReason(3)).toBe("setup");
    expect(runReason(1)).toBe("checks");
    expect(runReason(null)).toBe("stopped");
  });

  it("minor 1187: a run the system stopped (no exit status) says so, whatever its harness knows", () => {
    expect(runReason(null, false)).toBe("stopped");
    expect(failureText("head", "stopped")).toContain("stopped before it finished (killed or out of memory)");
  });

  it("Review Focus 3: a commit whose run.mjs predates the setup exit says it can't tell", () => {
    expect(runReason(1, false)).toBe("unknown");
    expect(runReason(0, false)).toBeNull();
  });

  it("minor 1040: each reason has its own text", () => {
    const texts = (["install", "build", "setup", "checks", "unknown", "stopped"] as const).map((r) => failureText("base", r) as string);
    expect(new Set(texts).size).toBe(6);
    for (const t of texts) expect(t.startsWith("base run ")).toBe(true);
    expect(failureText("head", "install")).toContain("install");
  });
});

describe("minor 1042 — prune alone", () => {
  it("minor 1042 / Review Focus 4: --prune with anything else is a usage error", () => {
    const usage = "usage: screens:compare <base-ref> [--head <ref>] [--no-cache] | --prune";
    for (const argv of [["main", "--prune"], ["--prune", "--no-cache"], ["--prune", "--head", "x"]]) expect(() => parseCompareArgs(argv)).toThrow(usage);
    expect(parseCompareArgs(["--prune"])).toEqual({ base: null, head: null, noCache: false, prune: true });
  });
});

describe("minor 1046 — checkout roots", () => {
  it("minor 1046: normalizeReport masks each checkout root", () => {
    expect(normalizeReport('"http://localhost:61234/@fs/tmp/sin-a/packages/core/src/x.ts"', ["/tmp/sin-a"])).toBe(
      '"http://localhost:PORT/@fs<checkout>/packages/core/src/x.ts"',
    );
  });

  it("Review Focus 2: a root that is a prefix of another masks whole", () => {
    expect(normalizeReport("/tmp/x-2/a /tmp/x/b", ["/tmp/x", "/tmp/x-2"])).toBe("<checkout>/a <checkout>/b");
  });

  it("Review Focus 1: two reports differing only by their checkout roots compare equal, and only with the roots given", () => {
    const base = runDir({ "_report.json": '{"file":"/tmp/base-root/apps/web/src/a.ts"}' });
    const head = runDir({ "_report.json": '{"file":"/srv/repo/apps/web/src/a.ts"}' });
    expect(compareRuns(base, head, ["/tmp/base-root", "/srv/repo"]).same).toBe(1);
    expect(compareRuns(base, head).differ).toEqual(["_report.json"]);
  });
});
