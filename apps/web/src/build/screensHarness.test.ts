import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { LEGACY_OUTBOX_FILE, OUTBOX_FILE_PREFIX } from "../storage/clearUserData";
import { filesUnder, stripTsComments } from "../test/sourceScan";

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
      // The harness's own tests (#459: the store and the comparer are tested from here too; minors 1341, 1342: its page rules; Spec 17.9: its dock rules).
      .filter((f) => !["screensHarness.test.ts", "screensStore.test.ts", "screensCompare.test.ts", "screensPageRules.test.ts", "screensDockRules.test.ts"].some((t) => f.endsWith(join("build", t))))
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

  it("minors 1043, 1049: run.mjs empties .screens before the build, keeping store.mjs's VITE_CACHE", () => {
    const run = readFileSync(join(HARNESS, "run.mjs"), "utf8");
    expect(run).toMatch(/import \{[^}]*\bVITE_CACHE\b[^}]*\} from "\.\/store\.mjs"/);
    expect(run).not.toMatch(/const VITE_CACHE =/);
    expect(run.search(/for \(const name of fs\.readdirSync\(OUT\)\) if \(name !== VITE_CACHE\) fs\.rmSync\(path\.join\(OUT, name\), \{ recursive: true, force: true \}\)/)).toBeGreaterThan(-1);
    const emptied = run.search(/^emptyOut\(\);$/m);
    expect(emptied).toBeGreaterThan(-1);
    expect(emptied).toBeLessThan(run.indexOf('spawnSync("pnpm", ["--filter", "@sin/web^...", "run", "build"]'));
  });

  it("minor 1040: run.mjs exits RUN_SETUP_FAILED on every exit before capture starts", () => {
    const run = readFileSync(join(HARNESS, "run.mjs"), "utf8");
    const before = run.slice(0, run.indexOf('path.join(here, "capture.mjs")'));
    expect(before).not.toContain("process.exit(1)");
    expect(before.match(/process\.exit\(RUN_SETUP_FAILED\)/g)?.length ?? 0).toBeGreaterThanOrEqual(4);
    expect(run).toMatch(/import \{[^}]*\bRUN_SETUP_FAILED\b[^}]*\} from "\.\/compareRuns\.mjs"/);
  });

  it("minor 1041: run.mjs skips the kept run, not the keep, when the server is to stay up", () => {
    const run = readFileSync(join(HARNESS, "run.mjs"), "utf8");
    const lines = run.split("\n");
    expect(lines.find((l) => l.includes("lookup(store.root"))).toContain("SCREENS_KEEP_SERVER");
    expect(lines.filter((l) => l.includes("keep(store.root")).some((l) => l.includes("SCREENS_KEEP_SERVER"))).toBe(false);
  });

  it("minor 1046: run.mjs records its checkout root in a kept run", () => {
    const run = readFileSync(join(HARNESS, "run.mjs"), "utf8");
    expect(run).toMatch(/keep\(store\.root, store\.key, OUT, \{ commit: store\.commit, root: /);
  });

  it("minor 1119: the section-name check splits words where a browser may break", () => {
    const from = capture.indexOf("// #452: a section name breaks");
    const block = capture.slice(from, capture.indexOf("runs past its row", from));
    expect(from).toBeGreaterThan(-1);
    // Minor 1186: an en dash, an em dash and a zero-width space are break points too.
    expect(block).toContain("matchAll(/[^\\s\\-\\u2010\\u2013\\u2014\\u200B/]+/g)");
    expect(block).not.toContain("matchAll(/\\S+/g)");
  });

  it("final review: z16 needs a stepper inside the open sheet, not one behind it", () => {
    expect(capture).toMatch(/if \(row\.closest\("dialog\[open\]"\)\) counts\["sheet-stepper"\] \+= 1;/);
    const at = capture.indexOf('name: "z16-result-amrap"');
    expect(at).toBeGreaterThan(-1);
    expect(capture.slice(at, at + 700)).toContain('needs: ["sheet-stepper"]');
  });

  it("final review: run.mjs empties .screens before anything can exit, and a failed setup step exits RUN_SETUP_FAILED", () => {
    const run = readFileSync(join(HARNESS, "run.mjs"), "utf8");
    const emptied = run.search(/^emptyOut\(\);$/m);
    expect(emptied).toBeGreaterThan(-1);
    expect(emptied).toBeLessThan(run.indexOf("SCREENS_CACHE is 1 or refresh"));
    const storeBlock = run.slice(run.indexOf("let store = null;"), run.indexOf('spawnSync("pnpm", ["--filter", "@sin/web^...", "run", "build"]'));
    expect(storeBlock).toMatch(/\} catch \(error\) \{[^}]*process\.exit\(RUN_SETUP_FAILED\);/);
  });

  it("final review: with SCREENS_KEEP_SERVER=1, a server that never started still exits with run.mjs's status", () => {
    const run = readFileSync(join(HARNESS, "run.mjs"), "utf8");
    expect(run).toContain('if (started && process.env.SCREENS_KEEP_SERVER === "1") {');
  });

  it("minor 1039: compare.mjs checks --head's harness as well as the base's", () => {
    const compare = readFileSync(join(HARNESS, "compare.mjs"), "utf8");
    expect(compare).toContain('const refs = [[args.base, "base"], ...(args.head ? [[args.head, "head"]] : [])];');
    expect(compare.match(/supportsFixedClock\(/g)).toHaveLength(1);
  });

  it("run.mjs reads and writes the store only behind SCREENS_CACHE, and never for a dirty tree", () => {
    const run = readFileSync(join(HARNESS, "run.mjs"), "utf8");
    expect(run).toMatch(/process\.env\.SCREENS_CACHE/);
    expect(run).toMatch(/isDirty\(/);
    expect(run).toContain("uncommitted changes, the store is not used");
  });

  it("run.mjs builds web's workspace packages before every shoot, so a run draws its own commit's core", () => {
    // capture.mjs and data.mjs import @sin/core from packages/core/dist, which the key's source tree doesn't cover;
    // compare's head run in place goes through run.mjs without the store, so the build can't wait on one.
    const run = readFileSync(join(HARNESS, "run.mjs"), "utf8");
    const build = run.indexOf('spawnSync("pnpm", ["--filter", "@sin/web^...", "run", "build"]');
    expect(build).toBeGreaterThan(-1);
    expect(run.slice(Math.max(0, build - 40), build)).not.toMatch(/if \(store\)/);
    expect(build).toBeLessThan(run.indexOf('path.join(here, "capture.mjs")'));
  });

  it("run.mjs keeps a run only if the tree still has the key it started with", () => {
    const run = readFileSync(join(HARNESS, "run.mjs"), "utf8");
    const shot = run.indexOf('path.join(here, "capture.mjs")');
    const recheck = run.indexOf("currentKey(", shot);
    expect(recheck).toBeGreaterThan(shot);
    expect(recheck).toBeLessThan(run.indexOf("keep(store.root", shot));
    expect(run).toContain("the tree changed during the run; not kept");
  });

  it("compare.mjs cleans up on Ctrl-C or SIGTERM, and its runs never leave a server running", () => {
    const compare = readFileSync(join(HARNESS, "compare.mjs"), "utf8");
    expect(compare).toMatch(/for \(const signal of \["SIGINT", "SIGTERM"\]\) process\.on\(signal,/);
    expect(compare).toContain("delete env.SCREENS_KEEP_SERVER;");
    expect(compare).toMatch(/process\.exit\(interrupted \? 130 : exit\)/);
    // The handler runs on an event-loop turn, which awaits after a blocking spawnSync never give it (a stopped
    // child's status can't say so either: Playwright closes the browser on SIGINT, so capture fails, exit 1).
    expect(compare).toContain("const signalsHeard = () => new Promise((resolve) => setImmediate(resolve));");
    expect(compare.match(/await signalsHeard\(\);\s*if \(interrupted\b/g)).toHaveLength(4);
  });

  it("a fixed workout start is never after the instant its page is shot at (a later start reads 0:00)", async () => {
    // @ts-expect-error — a plain .mjs build script with no types
    const D = await import("../../scripts/screens/data.mjs");
    const data = readFileSync(join(HARNESS, "data.mjs"), "utf8");
    for (const [, iso] of [...capture.matchAll(/startedAt: "(20\d\d-[^"]+)"/g), ...data.matchAll(/startedAt: "(20\d\d-[^"]+)"/g)]) {
      expect(Date.parse(iso!), iso).toBeLessThanOrEqual(D.FIXED_NOW);
    }
    // Minor 530's long moment starts on Sep 30 (the longest names) and is shot 66 days on, at four-digit hours.
    expect(Date.parse(D.LONG_MOMENT_START)).toBeLessThan(D.LONG_MOMENT_NOW);
    expect((D.LONG_MOMENT_NOW - Date.parse(D.LONG_MOMENT_START)) / 3_600_000).toBeGreaterThanOrEqual(1000);
    expect(capture.match(/await ctx\.clock\.setSystemTime\(D\.LONG_MOMENT_NOW\);\s*state\.almostDone = \{ \.\.\.D\.active, startedAt: D\.LONG_MOMENT_START \};/g)).toHaveLength(2);
  });

  it("a step that runs past STEP_MAX_MS is skipped with its name, never a silent hang", () => {
    expect(capture).toMatch(/const STEP_MAX_MS = 5 \* 60_000;/);
    const body = capture.slice(capture.indexOf("async function tryStep("), capture.indexOf("// Spec 17.7 AC2"));
    expect(body).toMatch(/Promise\.race\(\[run, overdue\]\)/);
    expect(body).toContain("clearTimeout(");
  });

  it("no longer waits out Hevy's quiet minute", () => {
    expect(capture).not.toMatch(/waitOutQuietMinute|quiet\.mjs/);
    expect(existsSync(join(HARNESS, "quiet.mjs"))).toBe(false);
  });
});

describe("minor 625 — the harness and the smoke name the outbox keys through the app's constants", () => {
  const capture = readFileSync(join(HARNESS, "capture.mjs"), "utf8");

  it("minor 625: capture.mjs defines both keys once, equal to the app's, and writes no other", () => {
    expect(capture.match(/^const OUTBOX_FILE_PREFIX = "([^"]+)";$/m)?.[1]).toBe(OUTBOX_FILE_PREFIX);
    expect(capture.match(/^const LEGACY_OUTBOX_FILE = "([^"]+)";$/m)?.[1]).toBe(LEGACY_OUTBOX_FILE);
    expect(capture.match(/sin:workout:outbox/g)).toHaveLength(2);
  });

  it("minor 625: e2e/helpers.ts imports both keys from the app and writes neither", () => {
    const helpers = readFileSync(join(WEB, "e2e", "helpers.ts"), "utf8");
    expect(helpers).toContain('from "../src/storage/clearUserData"');
    expect(helpers).toMatch(/\bLEGACY_OUTBOX_FILE\b/);
    expect(helpers).toMatch(/\bOUTBOX_FILE_PREFIX\b/);
    expect(helpers).not.toContain('"sin:workout:outbox');
  });
});

describe("17.9 AC32 — the harness finds the current card wherever the panel is", () => {
  // In docked mode the panel's form is in the dock slot, not in the card, so a lookup that asks for the card that
  // holds the form finds nothing at 390 × 844 (minor-free: A1's screens run skipped "delete confirm (live)" on it).
  const capture = stripTsComments(readFileSync(join(HARNESS, "capture.mjs"), "utf8"));

  it("no lookup asks for the article that holds the form", () => {
    const lines = capture.split("\n").flatMap((line, i) => (/article:has\(form\)|closest\("article"\)/.test(line) ? [i + 1] : []));
    expect(lines).toEqual([]);
  });

  it("defines currentCard, the one lookup", () => {
    expect(capture).toMatch(/async function currentCard\(page\)|const currentCard = /);
  });
});

// The screens run: the dock's thresholds moved to where each form fits as built (owner option 1, 2026-12-24); the
// harness shoots at them and decides docked or fallback by them, so its copies must follow ui/dockMode.ts.
describe("17.9 AC8 — the harness's dock heights are the app's thresholds", () => {
  it("DOCK_FULL_PX and DOCK_COMPACT_PX are the dock mode's rem literals at 16 px", () => {
    const mode = readFileSync(join(SRC, "ui", "dockMode.ts"), "utf8");
    const capture = readFileSync(join(HARNESS, "capture.mjs"), "utf8");
    const rem = (name: string) => Number(new RegExp(`${name} = "\\(min-height: ([\\d.]+)rem\\)"`).exec(mode)?.[1]);
    const px = (name: string) => Number(new RegExp(`^const ${name} = (\\d+);`, "m").exec(capture)?.[1]);
    expect(px("DOCK_FULL_PX")).toBe(rem("DOCK_FULL_QUERY") * 16);
    expect(px("DOCK_COMPACT_PX")).toBe(rem("DOCK_COMPACT_QUERY") * 16);
  });
});
