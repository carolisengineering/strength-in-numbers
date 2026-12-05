// #459: the pure half of screens:compare. Two run folders are compared file by file, byte for byte; _report.json is
// compared after normalizeReport, because a run in a temporary checkout serves on another port.
import fs from "node:fs";
import path from "node:path";

import { VITE_CACHE } from "./store.mjs";

const USAGE = "usage: screens:compare <base-ref> [--head <ref>] [--no-cache] | --prune";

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

/** The run-only parts of _report.json: the server's port (its `base` field and the console-error URLs). */
export function normalizeReport(text) {
  return text.replace(/localhost:\d+/g, "localhost:PORT");
}

function sameFile(rel, a, b) {
  const x = fs.readFileSync(a);
  const y = fs.readFileSync(b);
  if (path.posix.basename(rel) === "_report.json") return normalizeReport(x.toString("utf8")) === normalizeReport(y.toString("utf8"));
  return x.equals(y);
}

export function compareRuns(baseDir, headDir) {
  const base = new Set(listFiles(baseDir));
  const head = new Set(listFiles(headDir));
  const result = { same: 0, differ: [], onlyBase: [], onlyHead: [] };
  for (const rel of base) {
    if (!head.has(rel)) result.onlyBase.push(rel);
    else if (sameFile(rel, path.join(baseDir, rel), path.join(headDir, rel))) result.same += 1;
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

/** A commit whose harness draws from the fixed instant; an older one can't produce a repeatable run. */
export function supportsFixedClock(dataMjsSource) {
  return dataMjsSource.includes("export const FIXED_NOW");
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
  return args;
}
