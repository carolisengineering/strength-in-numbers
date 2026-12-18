// #459: kept screens runs. A passed run is stored under a key for exactly what it draws (the web and packages
// trees, the lockfile, which pins Playwright and so Chromium, the root build settings, the run's selection and the
// machine), in the main checkout's .git, so every worktree shares it and none tracks it. When in doubt, re-shoot:
// a dirty tree never reads or writes the store, and an entry still being written is never found. Each run's partial
// is its own, and a prune removes only one over an hour old.
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const KEY_VERSION = 2;
export const KEY_FILES = ["pnpm-lock.yaml", "tsconfig.base.json", ".npmrc"];
export const KEY_PATHS = ["apps/web", "packages", ...KEY_FILES];
/** Vite's dependency cache, inside .screens (vite.config.mjs `cacheDir`): served from during a run, not part of it. */
export const VITE_CACHE = ".vite-cache";
/** A `fs.cpSync` filter that copies a run without Vite's cache. */
export const notViteCache = (src) => path.basename(src) !== VITE_CACHE;
/** A keep's folder while it is written: `<key>.partial-<pid>-<random>`, or the older `<key>.partial`. */
const isPartial = (name) => name.includes(".partial");
/** A partial younger than this may be another worktree's keep still being written (minor 1036). */
const PARTIAL_MAX_AGE_MS = 60 * 60 * 1000;

function git(cwd, ...args) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function oidAt(repoRoot, ref, rel) {
  try {
    return git(repoRoot, "rev-parse", "--verify", "--quiet", `${ref}:${rel}`);
  } catch {
    return null;
  }
}

/**
 * Minor 1037: the names `value` lists, in `allowed`'s order and each once, whatever order and repeats were typed, so the
 * key and the run's report agree. `undefined` is all of them. An unknown name (case counts) or an empty list throws,
 * naming the variable.
 */
export function selectionList(value, allowed, name) {
  if (value === undefined) return [...allowed];
  const typed = value.split(",").map((s) => s.trim()).filter(Boolean);
  const unknown = typed.find((t) => !allowed.includes(t));
  if (unknown !== undefined) throw new Error(`${name}: unknown name "${unknown}"; use ${allowed.join(", ")}`);
  if (typed.length === 0) throw new Error(`${name}: names none; use ${allowed.join(", ")}`);
  return allowed.filter((a) => typed.includes(a));
}

/** The run's selection, as run.mjs and capture.mjs read it, in the tool's own order (light, dark; mobile, desktop). */
export function selectionFrom(env) {
  return {
    themes: selectionList(env.SCREENS_THEMES, ["light", "dark"], "SCREENS_THEMES"),
    devices: selectionList(env.SCREENS_DEVICES, ["mobile", "desktop"], "SCREENS_DEVICES"),
  };
}

/** Everything a run at `ref` draws from. */
export function keyInputs(repoRoot, ref = "HEAD", env = process.env) {
  const blobs = {};
  for (const file of KEY_FILES) blobs[file] = oidAt(repoRoot, ref, file);
  return {
    version: KEY_VERSION,
    webTree: oidAt(repoRoot, ref, "apps/web"),
    packagesTree: oidAt(repoRoot, ref, "packages"),
    blobs,
    selection: selectionFrom(env),
    platform: `${process.platform}-${process.arch}-${os.release()}`,
  };
}

export function cacheKey(inputs) {
  // The selection sorted (code review on minor 1037): runs kept before the run order changed, by an older commit's
  // run.mjs, were keyed sorted, and a compare against that commit must still find them.
  const canonical = JSON.stringify([
    inputs.version,
    inputs.webTree,
    inputs.packagesTree,
    KEY_FILES.map((f) => [f, inputs.blobs[f] ?? null]),
    [...inputs.selection.themes].sort(),
    [...inputs.selection.devices].sort(),
    inputs.platform,
  ]);
  return createHash("sha256").update(canonical).digest("hex");
}

/** Uncommitted or untracked changes under anything the key reads. */
export function isDirty(repoRoot) {
  return git(repoRoot, "status", "--porcelain", "--", ...KEY_PATHS) !== "";
}

/** The key for what the tree draws now: null while it has uncommitted changes under the keyed paths. */
export function currentKey(repoRoot, env = process.env) {
  return isDirty(repoRoot) ? null : cacheKey(keyInputs(repoRoot, "HEAD", env));
}

export function storeRoot(repoRoot) {
  return path.join(path.resolve(repoRoot, git(repoRoot, "rev-parse", "--git-common-dir")), "sin-screens");
}

export function lookup(root, key) {
  const dir = path.join(root, key);
  return fs.existsSync(path.join(dir, "meta.json")) ? dir : null;
}

/**
 * Copies `fromDir` in as `key`: to this run's own partial first, meta.json last, then renamed into place. Minor 1185:
 * a failed copy, write or rename removes this run's partial before it throws, so nothing full-size is left to count
 * toward the size warning. A rename that meets an entry (`ENOTEMPTY` / `EEXIST`) means another worktree kept the same
 * key between the removal and the rename; it is the same run, so that entry is returned.
 */
export function keep(root, key, fromDir, meta) {
  const partial = path.join(root, `${key}.partial-${process.pid}-${randomBytes(4).toString("hex")}`);
  const final = path.join(root, key);
  fs.mkdirSync(root, { recursive: true });
  try {
    fs.cpSync(fromDir, partial, { recursive: true, filter: notViteCache });
    fs.writeFileSync(path.join(partial, "meta.json"), JSON.stringify({ ...meta, key, createdAt: new Date().toISOString() }, null, 1));
    // The old entry stops being an entry first, so a crash mid-removal leaves nothing lookup finds.
    fs.rmSync(path.join(final, "meta.json"), { force: true });
    fs.rmSync(final, { recursive: true, force: true });
    fs.renameSync(partial, final);
    return final;
  } catch (error) {
    fs.rmSync(partial, { recursive: true, force: true });
    if ((error?.code === "ENOTEMPTY" || error?.code === "EEXIST") && lookup(root, key)) return final;
    throw error;
  }
}

/** Keeps the newest `keepN` entries; removes the rest and any partial over an hour old. Returns the removed keys. */
export function prune(root, keepN) {
  if (!Number.isInteger(keepN) || keepN < 1) throw new Error(`the store keeps a whole number of at least 1 runs, not ${keepN}`);
  if (!fs.existsSync(root)) return [];
  const entries = [];
  for (const name of fs.readdirSync(root)) {
    const dir = path.join(root, name);
    if (isPartial(name)) {
      try {
        if (Date.now() - fs.statSync(dir).mtimeMs > PARTIAL_MAX_AGE_MS) fs.rmSync(dir, { recursive: true, force: true });
      } catch { /* removed by its own run meanwhile */ }
      continue;
    }
    try {
      entries.push({ name, at: JSON.parse(fs.readFileSync(path.join(dir, "meta.json"), "utf8")).createdAt ?? "" });
    } catch { /* not an entry */ }
  }
  entries.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  const removed = entries.slice(keepN).map((e) => e.name);
  for (const name of removed) fs.rmSync(path.join(root, name), { recursive: true, force: true });
  return removed;
}

export function storeBytes(root) {
  let total = 0;
  const walk = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(p);
      else total += fs.statSync(p).size;
    }
  };
  if (fs.existsSync(root)) walk(root);
  return total;
}

/** Runs `fn(dir)` in a temporary detached worktree at `commit`, and always removes the worktree. */
export async function withTempWorktree(repoRoot, commit, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sin-screens-base-"));
  try {
    git(repoRoot, "worktree", "add", "--detach", "--quiet", dir, commit);
    return await fn(dir);
  } finally {
    try {
      git(repoRoot, "worktree", "remove", "--force", dir);
    } catch { /* already gone */ }
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
