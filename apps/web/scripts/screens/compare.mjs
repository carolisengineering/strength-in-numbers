// `pnpm --filter @sin/web run screens:compare <base-ref> [--head <ref>] [--no-cache] | --prune` (#459): shoot the
// screens at two commits and list only the files that really differ. The base is shot in a temporary detached
// worktree (or taken from the store, when a passed run of exactly that code is kept); the head is the working tree,
// or another ref with --head. Exit 0 when every file matches, 1 when any differs or is on one side only, 2 when the
// comparison couldn't be made. The report and both copies of each differing file go to apps/web/.screens-compare/.
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { setImmediate } from "node:timers";
import { fileURLToPath } from "node:url";

import { compareRuns, parseCompareArgs, supportsFixedClock, writeCompareReport } from "./compareRuns.mjs";
import { cacheKey, isDirty, keyInputs, lookup, notViteCache, prune, storeBytes, storeRoot, withTempWorktree } from "./store.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(here, "../..");
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const repo = git(webRoot, "rev-parse", "--show-toplevel");
const root = storeRoot(repo);
const OUT = path.join(webRoot, ".screens-compare");
const KEEP = Number(process.env.SCREENS_CACHE_KEEP ?? 6);
const SIZE_WARN = 3 * 1024 ** 3;
const temps = [];

// #459: Ctrl-C reaches the whole process group, so the run in progress stops; this process waits for it, then
// stops before the next step and removes the temporary checkout and folders on its way out.
let interrupted = false;
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => { interrupted = true; });
// The handler runs on an event-loop turn, which the awaits after a blocking spawnSync never give it; this does.
const signalsHeard = () => new Promise((resolve) => setImmediate(resolve));

let args;
try {
  args = parseCompareArgs(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exit(2);
}

const gib = (bytes) => `${(bytes / 1024 ** 3).toFixed(1)} GiB`;
function sizeLine() {
  const bytes = storeBytes(root);
  if (bytes > SIZE_WARN) console.log(`the store holds ${gib(bytes)}; \`screens:compare --prune\` keeps the newest ${KEEP}`);
}

if (args.prune) {
  let removed;
  try {
    removed = prune(root, KEEP);
  } catch (error) {
    console.error(`SCREENS_CACHE_KEEP: ${error.message}`);
    process.exit(2);
  }
  console.log(removed.length ? `removed: ${removed.map((k) => k.slice(0, 12)).join(", ")}` : "nothing to remove");
  console.log(`the store holds ${gib(storeBytes(root))} (${root})`);
  process.exit(0);
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function resolveCommit(ref) {
  try {
    return git(repo, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`);
  } catch {
    throw new Error(`${ref} is not a commit`);
  }
}

/** The kept run for `commit`, when caching is on and one exists. */
function kept(commit) {
  if (args.noCache) return null;
  return lookup(root, cacheKey(keyInputs(repo, commit)));
}

/** Runs the harness in `checkoutRoot` and copies its output into a new temporary folder. */
async function shoot(checkoutRoot, useStore) {
  const port = await freePort();
  const env = { ...process.env, SCREENS_PORT: String(port) };
  delete env.SCREENS_CACHE;
  delete env.SCREENS_KEEP_SERVER; // its server would keep run.mjs, and so this wait, alive
  if (useStore) env.SCREENS_CACHE = "1";
  const run = spawnSync(process.execPath, [path.join(checkoutRoot, "apps/web/scripts/screens/run.mjs")], { cwd: path.join(checkoutRoot, "apps/web"), stdio: "inherit", env });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sin-screens-run-"));
  temps.push(dir);
  const shots = path.join(checkoutRoot, "apps/web/.screens");
  if (fs.existsSync(shots)) fs.cpSync(shots, dir, { recursive: true, filter: notViteCache });
  return { dir, ok: run.status === 0 };
}

/** A commit's run: kept, or shot in a temporary detached worktree. */
async function runAt(ref, label) {
  const commit = resolveCommit(ref);
  const hit = kept(commit);
  if (hit) {
    console.log(`screens:compare: ${label} ${ref} (${commit.slice(0, 12)}): kept run, nothing shot`);
    return { dir: hit, ok: true, commit };
  }
  console.log(`screens:compare: ${label} ${ref} (${commit.slice(0, 12)}): shooting in a temporary checkout`);
  return withTempWorktree(repo, commit, async (dir) => {
    const pnpm = (...a) => spawnSync("pnpm", a, { cwd: dir, stdio: "inherit" }).status === 0;
    const failed = { dir: null, ok: false, commit };
    const installed = pnpm("install", "--frozen-lockfile", "--prefer-offline");
    await signalsHeard();
    if (interrupted || !installed) return failed;
    const built = pnpm("--filter", "@sin/web^...", "run", "build");
    await signalsHeard();
    if (interrupted || !built) return failed;
    return { ...(await shoot(dir, !args.noCache)), commit };
  });
}

/** The working tree's run: kept when clean and kept, else shot in place. */
async function runHere() {
  const dirty = isDirty(repo);
  const commit = git(repo, "rev-parse", "HEAD");
  if (!dirty) {
    const hit = kept(commit);
    if (hit) {
      console.log(`screens:compare: head (working tree, ${commit.slice(0, 12)}): kept run, nothing shot`);
      return { dir: hit, ok: true, label: `working tree at ${commit.slice(0, 12)}` };
    }
  }
  console.log(`screens:compare: head (working tree${dirty ? ", uncommitted changes" : ""}): shooting`);
  return { ...(await shoot(repo, !dirty && !args.noCache)), label: `working tree at ${commit.slice(0, 12)}${dirty ? " with uncommitted changes" : ""}` };
}

/** The comparison; returns the exit code, so the temporary folders are always removed. */
async function main() {
  const baseCommit = resolveCommit(args.base);
  let dataSource = "";
  try {
    dataSource = git(repo, "show", `${baseCommit}:apps/web/scripts/screens/data.mjs`);
  } catch { /* no harness at that commit */ }
  if (!supportsFixedClock(dataSource)) {
    console.error(`${args.base} predates the fixed clock (#459); its runs can't be compared byte for byte`);
    return 2;
  }

  const base = await runAt(args.base, "base");
  await signalsHeard();
  if (interrupted) return 130;
  if (!base.ok) {
    console.error("base run failed its checks; nothing compared");
    return 2;
  }
  const head = args.head ? { ...(await runAt(args.head, "head")), label: args.head } : await runHere();
  await signalsHeard();
  if (interrupted) return 130;
  if (!head.dir) {
    console.error("head run could not start; nothing compared");
    return 2;
  }

  const result = compareRuns(base.dir, head.dir);
  writeCompareReport(OUT, result, base.dir, head.dir, [
    `base: ${args.base} (${base.commit})`,
    `head: ${head.label}${head.ok ? "" : " (its run failed its checks)"}`,
  ]);
  console.log(`\nsame ${result.same} · differ ${result.differ.length} · only in base ${result.onlyBase.length} · only in head ${result.onlyHead.length}`);
  for (const rel of result.differ) console.log(`  differ: ${rel}`);
  for (const rel of result.onlyBase) console.log(`  only in base: ${rel}`);
  for (const rel of result.onlyHead) console.log(`  only in head: ${rel}`);
  console.log(`report: ${path.join(OUT, "report.txt")}`);
  sizeLine();
  if (!head.ok) {
    console.error("head run failed its checks");
    return 2;
  }
  return result.differ.length || result.onlyBase.length || result.onlyHead.length ? 1 : 0;
}

let exit = 2;
try {
  exit = await main();
} catch (error) {
  console.error(String(error?.message ?? error));
} finally {
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
}
process.exit(interrupted ? 130 : exit);
