// `pnpm --filter @sin/web run screens` (Spec 17.0 §6.10, AC18): start the harness Vite server (fake Auth0,
// fake API), capture every screen in light and dark at 390 px and 1280 px into apps/web/.screens/, stop the
// server. A dev tool for design review; not run in CI.
//
//   SCREENS_THEMES=light       only one theme       SCREENS_DEVICES=mobile   only one viewport
//   SCREENS_KEEP_SERVER=1      leave the server up  SCREENS_PORT=5287        the port (default 5287)
//   SCREENS_CACHE=1            reuse a kept run of exactly this code, or keep this one if it passes (#459)
//   SCREENS_CACHE=refresh      shoot, then replace the kept run
//
// Exit 0 when the run passes, 1 when a check fails, 3 (`RUN_SETUP_FAILED`) when it couldn't start shooting.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { RUN_SETUP_FAILED } from "./compareRuns.mjs";
import { VITE_CACHE, cacheKey, currentKey, isDirty, keep, keyInputs, lookup, selectionFrom, storeRoot } from "./store.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(here, "../..");
const require = createRequire(path.join(webRoot, "package.json"));
const PORT = Number(process.env.SCREENS_PORT ?? 5287);
const BASE = `http://localhost:${PORT}`;
const OUT = path.join(webRoot, ".screens");

// Placeholder config, not secrets: the fake Auth0 module ignores the tenant, and the API base URL is the
// harness server itself so Playwright can intercept /v1/*.
const HARNESS_ENV = {
  VITE_AUTH0_DOMAIN: "harness.example.auth0.com",
  VITE_AUTH0_CLIENT_ID: "harness-client-id",
  VITE_AUTH0_AUDIENCE: "https://api.strengthinnumbers.app",
  VITE_API_BASE_URL: BASE,
  VITE_APP_ENV: "local",
};

function portInUse(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host: "localhost" });
    socket.once("connect", () => { socket.destroy(); resolve(true); });
    socket.once("error", () => resolve(false));
  });
}

async function waitForServer(child) {
  for (let i = 0; i < 120; i++) {
    if (child.exitCode !== null) throw new Error(`vite exited with code ${child.exitCode}`);
    try {
      const res = await fetch(BASE + "/");
      if (res.ok) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error("vite did not start within 60 s");
}

/**
 * #459: every shoot starts empty, so no earlier, wider run's files linger beside this one's. Vite's dependency cache
 * (store.mjs's VITE_CACHE, vite.config.mjs `cacheDir`) stays: the server serves from it.
 */
function emptyOut() {
  if (fs.existsSync(OUT)) for (const name of fs.readdirSync(OUT)) if (name !== VITE_CACHE) fs.rmSync(path.join(OUT, name), { recursive: true, force: true });
}

// Minors 1043, 1049: emptied before anything can fail, so a run that can't start leaves nothing to be mistaken for
// its output.
emptyOut();

// Minor 1037: a theme or device the tool doesn't have stops the run before anything starts.
try {
  selectionFrom(process.env);
} catch (e) {
  console.error(`screens: ${e.message}`);
  process.exit(RUN_SETUP_FAILED);
}

// #459: the store (store.mjs, README). A tree with uncommitted changes under the keyed paths never reads or writes
// it, because its key can't name what it draws.
const CACHE = process.env.SCREENS_CACHE ?? "";
if (!["", "1", "refresh"].includes(CACHE)) {
  console.error(`SCREENS_CACHE is 1 or refresh, not ${JSON.stringify(CACHE)}`);
  process.exit(RUN_SETUP_FAILED);
}
let store = null;
// Final review: a git or store step that throws is a run that couldn't start, not one that failed its checks.
try {
  if (CACHE) {
    const repo = execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: webRoot, encoding: "utf8" }).trim();
    if (isDirty(repo)) console.log("screens: uncommitted changes, the store is not used");
    else {
      const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();
      store = { repo, root: storeRoot(repo), key: cacheKey(keyInputs(repo, commit)), commit };
      // Minor 1041: a kept run starts no server, so with SCREENS_KEEP_SERVER=1 it isn't reused; a passed run is still kept.
      const hit = CACHE === "1" && process.env.SCREENS_KEEP_SERVER !== "1" ? lookup(store.root, store.key) : null;
      if (CACHE === "1" && process.env.SCREENS_KEEP_SERVER === "1") console.log("screens: SCREENS_KEEP_SERVER=1, so a kept run isn't reused (the server must start)");
      if (hit) {
        fs.cpSync(hit, OUT, { recursive: true, filter: (src) => src !== path.join(hit, "meta.json") });
        console.log(`screens: kept run ${store.key.slice(0, 12)}, nothing shot`);
        console.log(`\nscreenshots: ${OUT}`);
        process.exit(0);
      }
    }
  }
} catch (error) {
  console.error("screens: reading the store failed; nothing shot:", error?.message ?? error);
  process.exit(RUN_SETUP_FAILED);
}

// #459: capture.mjs and data.mjs import @sin/core from packages/core/dist, which neither the store's key nor Vite's
// source alias covers, so every shoot builds web's workspace packages from the tree first.
const built = spawnSync("pnpm", ["--filter", "@sin/web^...", "run", "build"], { cwd: webRoot, stdio: "inherit" });
if (built.status !== 0) {
  console.error("screens: building web's workspace packages failed; nothing shot");
  process.exit(RUN_SETUP_FAILED);
}

if (await portInUse(PORT)) {
  console.error(`port ${PORT} is already in use; stop that process or set SCREENS_PORT`);
  process.exit(RUN_SETUP_FAILED);
}

const install = spawnSync(process.execPath, [require.resolve("@playwright/test/cli"), "install", "chromium"], { cwd: webRoot, stdio: "ignore" });
if (install.status !== 0) {
  console.error("could not install Playwright's Chromium");
  process.exit(RUN_SETUP_FAILED);
}

const viteBin = path.join(path.dirname(require.resolve("vite/package.json")), "bin", "vite.js");
const vite = spawn(process.execPath, [viteBin, "--config", path.join(here, "vite.config.mjs")], {
  cwd: webRoot,
  env: { ...process.env, ...HARNESS_ENV, SCREENS_PORT: String(PORT) },
  stdio: ["ignore", "pipe", "pipe"],
});
let viteLog = "";
vite.stdout.on("data", (d) => { viteLog += d; });
vite.stderr.on("data", (d) => { viteLog += d; });

const stop = () => { if (process.env.SCREENS_KEEP_SERVER !== "1" && vite.exitCode === null) vite.kill(); };
process.on("exit", stop);
process.on("SIGINT", () => { stop(); process.exit(130); });

let status = 0;
let started = true;
try {
  await waitForServer(vite);
} catch (error) {
  // Minor 1040: Vite not starting is a setup failure, not a failed check.
  console.error(String(error));
  console.error(viteLog);
  started = false;
  status = RUN_SETUP_FAILED;
}
if (started) try {
  const capture = spawnSync(process.execPath, [path.join(here, "capture.mjs"), BASE], { cwd: webRoot, stdio: "inherit", env: process.env });
  status = capture.status ?? 1;
  // Exit 3 means only "couldn't start shooting"; anything capture itself exits with is a failed run.
  if (status === RUN_SETUP_FAILED) status = 1;
  // An edit or a commit during the run means it may have drawn other code than its key names.
  if (store && status === 0 && currentKey(store.repo) !== store.key) console.warn("screens: the tree changed during the run; not kept");
  else if (store && status === 0) {
    // A run that can't be kept still passed: say so, and keep the run's own status.
    try {
      keep(store.root, store.key, OUT, { commit: store.commit, root: fs.realpathSync(store.repo) });
      console.log(`kept as ${store.key.slice(0, 12)}`);
    } catch (error) {
      console.warn(`screens: the run passed but could not be kept: ${error?.message ?? error}`);
    }
  }
  console.log(`\nscreenshots: ${OUT}`);
} catch (error) {
  console.error(String(error));
  console.error(viteLog);
  status = 1;
}
// Final review: a server that never started isn't left running; the run exits with its status.
if (started && process.env.SCREENS_KEEP_SERVER === "1") {
  console.log(`server left running at ${BASE} (pid ${vite.pid}); stop it with Ctrl-C`);
  vite.stdout.pipe(process.stdout);
  vite.stderr.pipe(process.stderr);
} else {
  // Stop the server explicitly: its open stdio pipes would otherwise keep this process alive.
  stop();
  process.exit(status);
}
