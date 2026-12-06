import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { filesUnder } from "../test/sourceScan";

// Spec 17.0 §6.10: the screenshot harness lives in apps/web/scripts/screens and must stay a dev tool.
const WEB = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SRC = join(WEB, "src");
const HARNESS = join(WEB, "scripts", "screens");

describe("AC18 — the screenshot harness is portable", () => {
  it("names no machine-specific path", () => {
    const offenders = filesUnder(HARNESS, /\.(mjs|js|md)$/).filter((f) => /\/Users\/|\/home\/|[A-Z]:\\\\/.test(readFileSync(f, "utf8")));
    expect(offenders).toEqual([]);
  });

  it("is a package script that writes into the gitignored .screens directory", () => {
    const pkg = JSON.parse(readFileSync(join(WEB, "package.json"), "utf8")) as { scripts: Record<string, string> };
    expect(pkg.scripts.screens).toBe("node scripts/screens/run.mjs");
    expect(readFileSync(join(WEB, "..", "..", ".gitignore"), "utf8")).toMatch(/^apps\/web\/\.screens\/$/m);
  });

  it("#459 — screens:compare is a package script whose report folder is gitignored", () => {
    const pkg = JSON.parse(readFileSync(join(WEB, "package.json"), "utf8")) as { scripts: Record<string, string> };
    expect(pkg.scripts["screens:compare"]).toBe("node scripts/screens/compare.mjs");
    expect(readFileSync(join(WEB, "..", "..", ".gitignore"), "utf8")).toMatch(/^apps\/web\/\.screens-compare\/$/m);
  });
});

describe("AC19 — the harness's fake Auth0 cannot reach production", () => {
  it("is aliased only by the harness's own Vite config", () => {
    expect(readFileSync(join(HARNESS, "vite.config.mjs"), "utf8")).toContain("fake-auth0-react.js");
    expect(readFileSync(join(WEB, "vite.config.ts"), "utf8")).not.toMatch(/scripts\/screens|fake-auth0/);
  });

  it("is never referenced from src/**", () => {
    const offenders = filesUnder(SRC, /\.(ts|tsx|css)$/)
      // The harness's own tests (#459: the store and the comparer are tested from here too).
      .filter((f) => !["screensHarness.test.ts", "screensStore.test.ts", "screensCompare.test.ts"].some((t) => f.endsWith(join("build", t))))
      .filter((f) => /scripts\/screens|fake-auth0-react/.test(readFileSync(f, "utf8")));
    expect(offenders).toEqual([]);
  });

  it("carries the marker that assert-build-output searches dist/ for", () => {
    const marker = "sin-screens-harness-fake-auth";
    expect(readFileSync(join(HARNESS, "fake-auth0-react.js"), "utf8")).toContain(marker);
    expect(readFileSync(join(WEB, "scripts", "assert-build-output.mjs"), "utf8")).toContain(marker);
  });
});

describe("#459 — one fixed instant", () => {
  it("data.mjs exports FIXED_NOW and reads no wall clock", () => {
    const data = readFileSync(join(HARNESS, "data.mjs"), "utf8");
    expect(data).toContain('export const FIXED_NOW = Date.parse("2026-06-10T15:30:00.000Z");');
    expect(data).not.toMatch(/Date\.now\(\)|new Date\(\)/);
  });

  it("the fake API stamps times from FIXED_NOW, not the wall clock", () => {
    expect(readFileSync(join(HARNESS, "capture.mjs"), "utf8")).not.toContain("new Date().toISOString()");
  });
});

describe("#459 — waits and shots are repeatable", () => {
  const capture = readFileSync(join(HARNESS, "capture.mjs"), "utf8");

  it("every real wait says it waits on the browser", () => {
    const bare = capture.split("\n").filter((l) => l.includes("waitForTimeout(") && !l.includes("// browser:"));
    expect(bare).toEqual([]);
  });

  it("no page script waits for an animation frame, which a paused clock never draws", () => {
    // The page's requestAnimationFrame is the fake clock's; inside page.evaluate (no timeout) it waits forever.
    expect(capture).not.toMatch(/requestAnimationFrame/);
  });

  it("the fake API mints its ids in order, never at random", () => {
    expect(capture).not.toMatch(/crypto\.randomUUID\(\)|Math\.random\(\)/);
  });

  it("Chromium rasterizes whole tiles, so a repaint's history can't change a pixel", () => {
    expect(capture).toMatch(/chromium\.launch\(\{ args: \["--disable-partial-raster"\] \}\)/);
  });

  it("every screenshot disables animations and hides the caret", () => {
    const shots = capture.split("\n").filter((l) => l.includes(".screenshot("));
    expect(shots.length).toBeGreaterThan(0);
    for (const l of shots) expect(l).toMatch(/animations: "disabled".*caret: "hide"/);
  });

  it("installs the page clock in the one way to open a context", () => {
    expect(capture).toMatch(/clock\.install\(\{ time: D\.FIXED_NOW \}\)/);
    expect(capture).toMatch(/clock\.pauseAt\(D\.FIXED_NOW\)/);
  });

  it("run.mjs starts each shoot from an empty .screens, keeping only Vite's cache", () => {
    const run = readFileSync(join(HARNESS, "run.mjs"), "utf8");
    const empties = run.search(/for \(const name of fs\.readdirSync\(OUT\)\) if \(name !== VITE_CACHE\) fs\.rmSync\(path\.join\(OUT, name\), \{ recursive: true, force: true \}\)/);
    expect(empties).toBeGreaterThan(-1);
    expect(run).toMatch(/const VITE_CACHE = "\.vite-cache";/);
    expect(empties).toBeLessThan(run.indexOf('path.join(here, "capture.mjs")'));
  });

  it("run.mjs reads and writes the store only behind SCREENS_CACHE, and never for a dirty tree", () => {
    const run = readFileSync(join(HARNESS, "run.mjs"), "utf8");
    expect(run).toMatch(/process\.env\.SCREENS_CACHE/);
    expect(run).toMatch(/isDirty\(/);
    expect(run).toContain("uncommitted changes, the store is not used");
  });

  it("run.mjs builds web's workspace packages before a shoot it will keep, so the run matches its key", () => {
    // capture.mjs and data.mjs import @sin/core from packages/core/dist, which the key's source tree doesn't cover.
    const run = readFileSync(join(HARNESS, "run.mjs"), "utf8");
    const build = run.search(/if \(store\) \{[^}]*spawnSync\("pnpm", \["--filter", "@sin\/web\^\.\.\.", "run", "build"\]/);
    expect(build).toBeGreaterThan(-1);
    expect(build).toBeLessThan(run.indexOf('path.join(here, "capture.mjs")'));
  });

  it("no longer waits out Hevy's quiet minute", () => {
    expect(capture).not.toMatch(/waitOutQuietMinute|quiet\.mjs/);
    expect(existsSync(join(HARNESS, "quiet.mjs"))).toBe(false);
  });
});
