// #459: the pure half of screens:compare. Two run folders are compared file by file, byte for byte; _report.json is
// compared after normalizeReport masks the server's port and each run's checkout root, because a run in a temporary
// checkout serves on another port from another folder.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { VITE_CACHE } from "./store.mjs";

const USAGE = "usage: screens:compare <base-ref> [--head <ref>] [--no-cache] | --prune";

/** run.mjs's exit when it couldn't start shooting (its package build, the port, Chromium or Vite); 1 is a failed check. */
export const RUN_SETUP_FAILED = 3;

/** @typedef {"install" | "build" | "setup" | "checks" | "unknown" | "stopped"} Reason */

/**
 * Why a run at a commit failed, from run.mjs's exit status: null when it passed. `knowsSetup` is false for a commit
 * whose run.mjs predates RUN_SETUP_FAILED, which exits 1 for both a failed check and a failed start (minor 1040).
 * @returns {Reason | null}
 */
export function runReason(status, knowsSetup = true) {
  if (status === 0) return null;
  // Minor 1187: no status means a signal ended it (killed, or out of memory), whatever the harness would have said.
  if (status === null) return "stopped";
  if (!knowsSetup) return "unknown";
  return status === RUN_SETUP_FAILED ? "setup" : "checks";
}

const FAILURE_PHRASES = {
  install: "could not install its dependencies in the temporary checkout",
  build: "could not build web's workspace packages",
  setup: "could not start shooting (its package build, the port, Chromium or Vite; its output is above)",
  checks: "failed its checks",
  unknown: "failed: a check, or it could not start (this commit's harness doesn't say which; its output is above)",
  stopped: "stopped before it finished (killed or out of memory)",
};

/**
 * Minor 1182: a file at a commit, read by `show`, or "" when git says the commit doesn't have it. Any other failure
 * (a read cut off by the output limit, git itself failing) is thrown, so it never reads as "this commit predates it".
 */
export function fileAtCommit(show) {
  try {
    return show();
  } catch (error) {
    const said = String(error?.stderr ?? "");
    if (/does not exist|exists on disk, but not in/.test(said)) return "";
    throw error;
  }
}

/**
 * A file's text at a commit (`git show <spec>`, trimmed). Minor 1343: git runs in the C locale, because
 * `fileAtCommit` recognizes a missing file by git's English message, which another `LANG` would translate.
 */
export function gitShow(repo, spec, run = execFileSync) {
  return run("git", ["show", spec], {
    cwd: repo,
    encoding: "utf8",
    maxBuffer: 64 * 1024 ** 2,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, LC_ALL: "C" },
  }).trim();
}

/** The sentence for a failed run, naming the step (minors 1040, 1043). */
export function failureText(side, reason) {
  return `${side} run ${FAILURE_PHRASES[reason]}`;
}

/** Every file under `dir` as a relative POSIX path, sorted; the store's meta.json and Vite's cache are not run files. */
export function listFiles(dir) {
  const out = [];
  const walk = (rel) => {
    for (const ent of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const child = rel ? `${rel}/${ent.name}` : ent.name;
      if (ent.isDirectory()) {
        if (ent.name !== VITE_CACHE) walk(child);
      }
      else if (child !== "meta.json") out.push(child);
    }
  };
  walk("");
  return out.sort();
}

/**
 * The run-only parts of _report.json: the server's port (its `base` field and the console-error URLs) and each run's
 * checkout root (Vite's `/@fs/` paths), longest root first so one that is a prefix of another never masks part of it.
 */
export function normalizeReport(text, roots = []) {
  let out = text.replace(/localhost:\d+/g, "localhost:PORT");
  for (const root of [...roots].filter(Boolean).sort((a, b) => b.length - a.length)) out = out.split(root).join("<checkout>");
  return out;
}

function sameFile(rel, a, b, roots) {
  const x = fs.readFileSync(a);
  const y = fs.readFileSync(b);
  if (path.posix.basename(rel) === "_report.json") return normalizeReport(x.toString("utf8"), roots) === normalizeReport(y.toString("utf8"), roots);
  return x.equals(y);
}

export function compareRuns(baseDir, headDir, roots = []) {
  const base = new Set(listFiles(baseDir));
  const head = new Set(listFiles(headDir));
  const result = { same: 0, differ: [], onlyBase: [], onlyHead: [] };
  for (const rel of base) {
    if (!head.has(rel)) result.onlyBase.push(rel);
    else if (sameFile(rel, path.join(baseDir, rel), path.join(headDir, rel), roots)) result.same += 1;
    else result.differ.push(rel);
  }
  for (const rel of head) if (!base.has(rel)) result.onlyHead.push(rel);
  return result;
}

/** Empties `outDir`, writes report.txt, and copies each differing file as `<name>.base<ext>` and `<name>.head<ext>`. */
export function writeCompareReport(outDir, result, baseDir, headDir, header = []) {
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });
  const lines = [
    ...header,
    `same: ${result.same}`,
    `differ: ${result.differ.length}`,
    `only in base: ${result.onlyBase.length}`,
    `only in head: ${result.onlyHead.length}`,
    "",
    ...(result.differ.length ? ["differ:", ...result.differ.map((r) => `  ${r}`)] : []),
    ...(result.onlyBase.length ? ["only in base:", ...result.onlyBase.map((r) => `  ${r}`)] : []),
    ...(result.onlyHead.length ? ["only in head:", ...result.onlyHead.map((r) => `  ${r}`)] : []),
  ];
  fs.writeFileSync(path.join(outDir, "report.txt"), lines.join("\n") + "\n");
  for (const rel of result.differ) {
    const ext = path.posix.extname(rel);
    const stem = rel.slice(0, rel.length - ext.length);
    fs.mkdirSync(path.join(outDir, path.posix.dirname(rel)), { recursive: true });
    fs.copyFileSync(path.join(baseDir, rel), path.join(outDir, `${stem}.base${ext}`));
    fs.copyFileSync(path.join(headDir, rel), path.join(outDir, `${stem}.head${ext}`));
  }
}

/**
 * A commit whose harness draws from the fixed instant and pauses the page clock there (f079c46 had only the first,
 * minor 1044); an older one can't produce a repeatable run. `data` and `capture` are that commit's data.mjs and
 * capture.mjs.
 */
export function supportsFixedClock({ data, capture }) {
  return data.includes("export const FIXED_NOW") && /clock\.pauseAt\(D\.FIXED_NOW\)/.test(capture);
}

export function parseCompareArgs(argv) {
  const args = { base: null, head: null, noCache: false, prune: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--no-cache") args.noCache = true;
    else if (a === "--prune") args.prune = true;
    else if (a === "--head") {
      const value = argv[i + 1];
      if (!value || value.startsWith("--")) throw new Error(USAGE);
      args.head = value;
      i += 1;
    } else if (a.startsWith("--") || args.base !== null) throw new Error(USAGE);
    else args.base = a;
  }
  if (args.base === null && !args.prune) throw new Error(USAGE);
  if (args.prune && argv.length !== 1) throw new Error(USAGE);
  return args;
}
