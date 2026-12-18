import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { release, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import fs from "node:fs";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// @ts-expect-error — a plain .mjs build script with no types
import { cacheKey, currentKey, isDirty, keep, keyInputs, lookup, prune, selectionFrom, withTempWorktree } from "../../scripts/screens/store.mjs";

// #459: the store keeps a passed screens run under a key for exactly what it draws.
const HEX40 = /^[0-9a-f]{40}$/;
let repo: string;
let root: string;

const git = (...args: string[]) =>
  execFileSync("git", ["-c", "user.email=test@example.com", "-c", "user.name=Test", "-c", "commit.gpgsign=false", ...args], { cwd: repo, encoding: "utf8" }).trim();
const write = (rel: string, text: string) => {
  mkdirSync(dirname(join(repo, rel)), { recursive: true });
  writeFileSync(join(repo, rel), text);
};
const commit = (message: string) => {
  git("add", "-A");
  git("commit", "-q", "-m", message);
};
const keyAt = (env: Record<string, string> = {}) => cacheKey(keyInputs(repo, "HEAD", env));

beforeEach(() => {
  repo = realpathSync(mkdtempSync(join(tmpdir(), "sin-store-repo-")));
  root = realpathSync(mkdtempSync(join(tmpdir(), "sin-store-root-")));
  git("init", "-q");
  write("apps/web/a.txt", "a");
  write("packages/core/b.txt", "b");
  write("pnpm-lock.yaml", "lock");
  write(".npmrc", "npmrc");
  commit("base");
});

afterEach(() => {
  rmSync(repo, { recursive: true, force: true });
  rmSync(root, { recursive: true, force: true });
});

describe("#459 — the store's key", () => {
  it("keyInputs reads each tree and file at the ref, a missing file as null", () => {
    const inputs = keyInputs(repo, "HEAD", {});
    expect(inputs.webTree).toMatch(HEX40);
    expect(inputs.packagesTree).toMatch(HEX40);
    expect(inputs.blobs["tsconfig.base.json"]).toBeNull();
    expect(inputs.blobs[".npmrc"]).toMatch(HEX40);
  });

  it("the key changes when any input changes", () => {
    const base = keyAt();
    expect(keyAt()).toBe(base);
    const keys = [base];
    for (const [rel, text] of [
      ["apps/web/a.txt", "a2"],
      ["packages/core/b.txt", "b2"],
      ["pnpm-lock.yaml", "lock2"],
      [".npmrc", "npmrc2"],
      ["tsconfig.base.json", "{}"],
    ] as const) {
      write(rel, text);
      commit(rel);
      keys.push(keyAt());
    }
    keys.push(keyAt({ SCREENS_THEMES: "light" }));
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("selectionFrom treats the default and its spelled-out form alike", () => {
    expect(selectionFrom({})).toEqual(selectionFrom({ SCREENS_THEMES: "dark, light", SCREENS_DEVICES: "desktop,mobile" }));
  });

  it("minor 1037: the selection is in the tool's own order, each name once, whatever was typed", () => {
    for (const typed of ["dark,light", " dark , light ", "light,dark,light"]) {
      expect(selectionFrom({ SCREENS_THEMES: typed }).themes).toEqual(["light", "dark"]);
      expect(keyAt({ SCREENS_THEMES: typed })).toBe(keyAt());
    }
    expect(selectionFrom({}).themes).toEqual(["light", "dark"]);
    expect(selectionFrom({ SCREENS_THEMES: "light,light" }).themes).toEqual(["light"]);
    expect(keyAt({ SCREENS_THEMES: "light,light" })).toBe(keyAt({ SCREENS_THEMES: "light" }));
    expect(selectionFrom({ SCREENS_DEVICES: "desktop" }).devices).toEqual(["desktop"]);
  });

  it("minor 1037 (code review): the key lists the selection sorted, as runs kept before the change were, so they still match", () => {
    const inputs = keyInputs(repo, "HEAD", {});
    const sorted = { ...inputs, selection: { themes: ["dark", "light"], devices: ["desktop", "mobile"] } };
    expect(cacheKey(inputs)).toBe(cacheKey(sorted));
    expect(cacheKey({ ...inputs, selection: { themes: ["light"], devices: ["mobile", "desktop"] } })).toBe(
      cacheKey({ ...inputs, selection: { themes: ["light"], devices: ["desktop", "mobile"] } }),
    );
  });

  it("minor 1037: an unknown or missing name stops the run and names the variable", () => {
    expect(() => selectionFrom({ SCREENS_THEMES: "blue" })).toThrow(/SCREENS_THEMES: unknown name "blue"; use light, dark/);
    expect(() => selectionFrom({ SCREENS_THEMES: "Light" })).toThrow(/SCREENS_THEMES: unknown name "Light"/);
    expect(() => selectionFrom({ SCREENS_DEVICES: "tablet" })).toThrow(/SCREENS_DEVICES: unknown name "tablet"; use mobile, desktop/);
    expect(() => selectionFrom({ SCREENS_THEMES: "" })).toThrow(/SCREENS_THEMES: names none/);
  });

  it("isDirty sees uncommitted and untracked changes under the keyed paths only", () => {
    expect(isDirty(repo)).toBe(false);
    write("docs/x.md", "x");
    expect(isDirty(repo)).toBe(false);
    write("apps/web/new.txt", "new");
    expect(isDirty(repo)).toBe(true);
  });

  it("currentKey is the clean tree's key, null while it has changes, and moves with a commit", () => {
    const before = currentKey(repo, {});
    expect(before).toBe(keyAt());
    write("apps/web/a.txt", "edited mid-run");
    expect(currentKey(repo, {})).toBeNull();
    commit("mid-run");
    expect(currentKey(repo, {})).not.toBe(before);
  });
});

const TWO_HOURS = 2 * 60 * 60 * 1000;
const ageBy = (dir: string, ms: number) => {
  const at = new Date(Date.now() - ms);
  utimesSync(dir, at, at);
};
const run = (text: string) => {
  const dir = mkdtempSync(join(tmpdir(), "sin-store-run-"));
  mkdirSync(join(dir, "light", "mobile"), { recursive: true });
  writeFileSync(join(dir, "light", "mobile", "01.png"), text);
  return dir;
};

describe("minor 1036 — partials", () => {
  it("minor 1036: keep never touches another run's partial for the same key", () => {
    for (const name of ["k1.partial", "k1.partial-1-abcd"]) {
      mkdirSync(join(root, name), { recursive: true });
      writeFileSync(join(root, name, "foreign.txt"), "theirs");
    }
    const kept = keep(root, "k1", run("one"), { commit: "c1" });
    expect(existsSync(join(root, "k1.partial", "foreign.txt"))).toBe(true);
    expect(existsSync(join(root, "k1.partial-1-abcd", "foreign.txt"))).toBe(true);
    expect(lookup(root, "k1")).toBe(kept);
  });

  const partials = () => readdirSync(root).filter((n) => n.includes(".partial-"));
  const failsWith = (code: string) => Object.assign(new Error(code), { code });

  it("minor 1185: a copy that fails halfway leaves no partial", () => {
    const spy = vi.spyOn(fs, "cpSync").mockImplementationOnce((_from, to) => {
      mkdirSync(to as string);
      writeFileSync(join(to as string, "a.png"), "x");
      throw new Error("disk full");
    });
    try {
      expect(() => keep(root, "k1", run("one"), { commit: "c1" })).toThrow("disk full");
    } finally {
      spy.mockRestore();
    }
    expect(partials()).toEqual([]);
    expect(lookup(root, "k1")).toBeNull();
  });

  it("minor 1185: a failed meta.json write leaves no partial", () => {
    const spy = vi.spyOn(fs, "writeFileSync").mockImplementationOnce(() => {
      throw new Error("disk full");
    });
    try {
      expect(() => keep(root, "k1", run("one"), { commit: "c1" })).toThrow("disk full");
    } finally {
      spy.mockRestore();
    }
    expect(partials()).toEqual([]);
  });

  for (const code of ["ENOTEMPTY", "EEXIST"]) {
    it(`minor 1185: a rename that meets an entry another run kept first (${code}) returns that entry`, () => {
      const spy = vi.spyOn(fs, "renameSync").mockImplementationOnce(() => {
        mkdirSync(join(root, "k1"), { recursive: true });
        writeFileSync(join(root, "k1", "meta.json"), "{}");
        throw failsWith(code);
      });
      let kept: string;
      try {
        kept = keep(root, "k1", run("one"), { commit: "c1" });
      } finally {
        spy.mockRestore();
      }
      expect(kept).toBe(join(root, "k1"));
      expect(lookup(root, "k1")).toBe(kept);
      expect(partials()).toEqual([]);
    });
  }

  it("minor 1185: any other rename failure is thrown, and still leaves no partial", () => {
    const spy = vi.spyOn(fs, "renameSync").mockImplementationOnce(() => {
      throw failsWith("EACCES");
    });
    try {
      expect(() => keep(root, "k1", run("one"), { commit: "c1" })).toThrow("EACCES");
    } finally {
      spy.mockRestore();
    }
    expect(partials()).toEqual([]);
  });

  it("Review Focus 5: prune leaves a partial younger than an hour and removes an older one", () => {
    for (const name of ["k1.partial-11-aa", "k2.partial-12-bb", "k3.partial"]) mkdirSync(join(root, name), { recursive: true });
    ageBy(join(root, "k2.partial-12-bb"), TWO_HOURS);
    ageBy(join(root, "k3.partial"), TWO_HOURS);
    expect(prune(root, 6)).toEqual([]);
    expect(existsSync(join(root, "k1.partial-11-aa"))).toBe(true);
    expect(existsSync(join(root, "k2.partial-12-bb"))).toBe(false);
    expect(existsSync(join(root, "k3.partial"))).toBe(false);
  });
});

describe("minor 1038 — the OS version is in the key", () => {
  it("minor 1038: keyInputs' platform names the OS release, under key version 2", () => {
    const inputs = keyInputs(repo, "HEAD", {});
    expect(inputs.platform).toBe(`${process.platform}-${process.arch}-${release()}`);
    expect(inputs.version).toBe(2);
  });
});

describe("minor 1047 — a failed worktree add", () => {
  it("minor 1047: withTempWorktree leaks no temp folder when git worktree add fails", async () => {
    // Minor 1184: its own temporary folder (os.tmpdir() reads TMPDIR on each call), so a screens:compare running at the
    // same time can't add a folder to the list.
    const ownTmp = realpathSync(mkdtempSync(join(tmpdir(), "sin-store-tmp-")));
    const oldTmp = process.env.TMPDIR;
    process.env.TMPDIR = ownTmp;
    try {
      const temps = () => readdirSync(tmpdir()).filter((n) => n.startsWith("sin-screens-base-")).sort();
      expect(tmpdir()).toBe(ownTmp);
      const before = temps();
      let called = false;
      await expect(
        withTempWorktree(repo, "no-such-commit", () => {
          called = true;
        }),
      ).rejects.toThrow();
      expect(called).toBe(false);
      expect(temps()).toEqual(before);
    } finally {
      if (oldTmp === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = oldTmp;
      rmSync(ownTmp, { recursive: true, force: true });
    }
  });
});

describe("#459 — keeping runs", () => {
  it("keep then lookup returns the kept run; a .partial entry is never found", () => {
    const kept = keep(root, "k1", run("one"), { commit: "c1" });
    expect(lookup(root, "k1")).toBe(kept);
    expect(readFileSync(join(kept, "light", "mobile", "01.png"), "utf8")).toBe("one");
    mkdirSync(join(root, "k2.partial"), { recursive: true });
    writeFileSync(join(root, "k2.partial", "meta.json"), "{}");
    expect(lookup(root, "k2")).toBeNull();
  });

  it("keep leaves Vite's dependency cache behind", () => {
    const from = run("one");
    mkdirSync(join(from, ".vite-cache", "deps"), { recursive: true });
    writeFileSync(join(from, ".vite-cache", "deps", "_metadata.json"), "{}");
    const kept = keep(root, "k1", from, { commit: "c1" });
    expect(existsSync(join(kept, ".vite-cache"))).toBe(false);
    expect(readFileSync(join(kept, "light", "mobile", "01.png"), "utf8")).toBe("one");
  });

  it("keep replaces an existing entry for the same key", () => {
    keep(root, "k1", run("one"), { commit: "c1" });
    const kept = keep(root, "k1", run("two"), { commit: "c2" });
    expect(readFileSync(join(kept, "light", "mobile", "01.png"), "utf8")).toBe("two");
  });

  it("prune keeps the newest N and removes leftovers", () => {
    for (const [k, at] of [["old", "2026-01-01"], ["mid", "2026-02-01"], ["new", "2026-03-01"]] as const) {
      mkdirSync(join(root, k), { recursive: true });
      writeFileSync(join(root, k, "meta.json"), JSON.stringify({ key: k, createdAt: `${at}T00:00:00.000Z` }));
    }
    mkdirSync(join(root, "left.partial"), { recursive: true });
    ageBy(join(root, "left.partial"), TWO_HOURS);
    expect(prune(root, 2)).toEqual(["old"]);
    expect(existsSync(join(root, "old"))).toBe(false);
    expect(existsSync(join(root, "left.partial"))).toBe(false);
    expect(existsSync(join(root, "mid"))).toBe(true);
    expect(existsSync(join(root, "new"))).toBe(true);
  });

  it("prune refuses a keep count that isn't a whole number of at least 1, and removes nothing", () => {
    mkdirSync(join(root, "only"), { recursive: true });
    writeFileSync(join(root, "only", "meta.json"), JSON.stringify({ key: "only", createdAt: "2026-01-01T00:00:00.000Z" }));
    for (const bad of [0, Number.NaN, Number(""), 1.5, -1]) expect(() => prune(root, bad)).toThrow(/at least 1/);
    expect(existsSync(join(root, "only", "meta.json"))).toBe(true);
  });

  it("keep drops the old entry's meta.json before removing the rest, so a crash never leaves a part entry that lookup finds", () => {
    const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../../scripts/screens/store.mjs"), "utf8");
    const body = src.slice(src.indexOf("export function keep("), src.indexOf("export function prune("));
    const dropMeta = body.indexOf('fs.rmSync(path.join(final, "meta.json"), { force: true });');
    expect(dropMeta).toBeGreaterThan(-1);
    expect(dropMeta).toBeLessThan(body.indexOf("fs.rmSync(final, { recursive: true, force: true });"));
  });

  it("withTempWorktree removes the worktree when its callback throws", async () => {
    let seen = "";
    await expect(
      withTempWorktree(repo, "HEAD", (dir: string) => {
        seen = dir;
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(git("worktree", "list", "--porcelain").split("\n").filter((l) => l.startsWith("worktree ")).length).toBe(1);
    expect(seen).not.toBe("");
    expect(existsSync(seen)).toBe(false);
  });
});
