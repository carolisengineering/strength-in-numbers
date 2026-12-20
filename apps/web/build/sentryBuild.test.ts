import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Plugin, PluginOption } from "vite";
import { afterEach, describe, expect, it, vi } from "vitest";

import { buildCommit, sentryBuildPlugins, sinBuildGuard, uploadWarning } from "./sentryBuild";

const C = "0123456789abcdef0123456789abcdef01234567";
// SENTRY_CONFIG_DIR is set so a test that loads the plugin makes no temp folder; the one test about it leaves it out.
const TOKEN_ENV = { SENTRY_AUTH_TOKEN: "sntrys_t", SENTRY_ORG: "o", SENTRY_PROJECT: "p", SENTRY_CONFIG_DIR: "/unused" };

function fakeLoad() {
  const sentryVitePlugin = vi.fn<(options: unknown) => PluginOption>(() => [{ name: "sentry-fake" }]);
  const load = vi.fn(async () => ({ sentryVitePlugin }));
  return { load, sentryVitePlugin };
}

const nameOf = (plugin: PluginOption): string | undefined =>
  plugin !== null && typeof plugin === "object" && !Array.isArray(plugin) && "name" in plugin ? plugin.name : undefined;

describe("Spec 13.1 AC30 — no token, no Sentry plugin and no maps", () => {
  it.each([
    ["unset", {}],
    ["empty (a missing GitHub secret)", { SENTRY_AUTH_TOKEN: "" }],
  ])("a token that is %s gives today's build: no plugin, no sourcemap key, nothing imported, nothing printed", async (_what, env) => {
    const { load } = fakeLoad();
    const write = vi.fn();
    const result = await sentryBuildPlugins({ ...env, SENTRY_ORG: "o", SENTRY_PROJECT: "p", SIN_COMMIT: C }, { load, write });
    expect(result).toEqual({ plugins: [] });
    expect("sourcemap" in result).toBe(false);
    expect(load).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });
});

describe("Spec 13.1 AC30 — with a token, hidden maps and exactly the design's options", () => {
  it("sets sourcemap hidden, calls the plugin once with the §3.1 options, and puts the guard last", async () => {
    const { load, sentryVitePlugin } = fakeLoad();
    const write = vi.fn();
    const result = await sentryBuildPlugins({ ...TOKEN_ENV, RENDER_GIT_COMMIT: C }, { load, write });
    expect(result.sourcemap).toBe("hidden");
    expect(sentryVitePlugin).toHaveBeenCalledTimes(1);
    expect(sentryVitePlugin.mock.calls[0]?.[0]).toEqual({
      org: "o",
      project: "p",
      authToken: "sntrys_t",
      telemetry: false,
      release: { name: C, inject: false, create: true, finalize: true, setCommits: false, deploy: false },
      sourcemaps: { delete: true },
      errorHandler: expect.any(Function),
    });
    expect(result.plugins).toHaveLength(2);
    expect(nameOf(result.plugins[1])).toBe("sin-build-guard");
    expect(write).not.toHaveBeenCalled();
  });
});

describe("Spec 13.1 Phase C — the bundled CLI sends no telemetry of its own and keeps out of the developer's CLI database", () => {
  it("sets SENTRY_CLI_NO_TELEMETRY and a fresh SENTRY_CONFIG_DIR before the plugin loads", async () => {
    const env: NodeJS.ProcessEnv = { ...TOKEN_ENV, SENTRY_CONFIG_DIR: undefined, SIN_COMMIT: C };
    const seen: NodeJS.ProcessEnv[] = [];
    const { sentryVitePlugin } = fakeLoad();
    const load = vi.fn(async () => {
      seen.push({ ...env });
      return { sentryVitePlugin };
    });
    const atExit: Array<() => void> = [];
    await sentryBuildPlugins(env, { load, write: vi.fn(), onExit: (fn) => atExit.push(fn) });
    expect(seen[0]?.SENTRY_CLI_NO_TELEMETRY).toBe("1");
    expect(seen[0]?.SENTRY_CONFIG_DIR).toMatch(/sin-sentry-cli-/);
    expect(existsSync(seen[0]?.SENTRY_CONFIG_DIR ?? "")).toBe(true);
    rmSync(seen[0]?.SENTRY_CONFIG_DIR ?? "", { recursive: true, force: true });
  });

  it("removes the folder it made when the build process exits", async () => {
    const env: NodeJS.ProcessEnv = { ...TOKEN_ENV, SENTRY_CONFIG_DIR: undefined, SIN_COMMIT: C };
    const atExit: Array<() => void> = [];
    await sentryBuildPlugins(env, { load: fakeLoad().load, write: vi.fn(), onExit: (fn) => atExit.push(fn) });
    const dir = env.SENTRY_CONFIG_DIR ?? "";
    expect(existsSync(dir)).toBe(true);
    expect(atExit).toHaveLength(1);
    atExit[0]?.();
    expect(existsSync(dir)).toBe(false);
  });

  it("never removes a SENTRY_CONFIG_DIR it was given", async () => {
    const onExit = vi.fn();
    await sentryBuildPlugins({ ...TOKEN_ENV, SIN_COMMIT: C }, { load: fakeLoad().load, write: vi.fn(), onExit });
    expect(onExit).not.toHaveBeenCalled();
  });

  it("keeps a SENTRY_CONFIG_DIR that is already set", async () => {
    const env: NodeJS.ProcessEnv = { ...TOKEN_ENV, SIN_COMMIT: C, SENTRY_CONFIG_DIR: "/somewhere/chosen" };
    await sentryBuildPlugins(env, { load: fakeLoad().load, write: vi.fn() });
    expect(env.SENTRY_CONFIG_DIR).toBe("/somewhere/chosen");
    expect(env.SENTRY_CLI_NO_TELEMETRY).toBe("1");
  });

  it.each([
    ["no token", {}],
    ["a token with no release commit", { SENTRY_AUTH_TOKEN: "sntrys_t" }],
  ])("changes nothing with %s", async (_what, extra) => {
    const env: NodeJS.ProcessEnv = { ...extra };
    await sentryBuildPlugins(env, { load: fakeLoad().load, write: vi.fn() });
    expect(env).toEqual(extra);
  });
});

describe("Spec 13.1 AC31 — one commit for the meta and the release", () => {
  it.each([
    ["SIN_COMMIT only", { SIN_COMMIT: C }, C],
    ["RENDER_GIT_COMMIT only", { RENDER_GIT_COMMIT: C }, C],
    ["both, different: SIN_COMMIT wins", { SIN_COMMIT: C, RENDER_GIT_COMMIT: "f".repeat(40) }, C],
    ["neither", {}, undefined],
  ])("buildCommit: %s", (_what, env, expected) => {
    expect(buildCommit(env)).toBe(expected);
  });

  it("with both set and different, the release is SIN_COMMIT", async () => {
    const { load, sentryVitePlugin } = fakeLoad();
    await sentryBuildPlugins({ ...TOKEN_ENV, SIN_COMMIT: C, RENDER_GIT_COMMIT: "f".repeat(40) }, { load, write: vi.fn() });
    expect(sentryVitePlugin.mock.calls[0]?.[0]).toMatchObject({ release: { name: C } });
  });

  it.each([
    ["dev", { SIN_COMMIT: "dev" }],
    ["a short commit", { SIN_COMMIT: "0123abc" }],
    ["no commit", {}],
  ])("a token with %s uploads nothing and warns once", async (_what, env) => {
    const { load } = fakeLoad();
    const write = vi.fn();
    expect(await sentryBuildPlugins({ ...TOKEN_ENV, ...env }, { load, write })).toEqual({ plugins: [] });
    expect(load).not.toHaveBeenCalled();
    expect(write.mock.calls).toEqual([["source maps not uploaded: no release commit"]]);
  });
});

describe("Spec 13.1 AC32 — a token without the org or the project warns and uploads nothing", () => {
  it.each([
    ["no SENTRY_ORG (an empty GitHub variable)", { SENTRY_ORG: "" }],
    ["no SENTRY_PROJECT", { SENTRY_PROJECT: undefined }],
  ])("%s: nothing loaded, no maps, one warning", async (_what, missing) => {
    const { load } = fakeLoad();
    const write = vi.fn();
    expect(await sentryBuildPlugins({ ...TOKEN_ENV, SIN_COMMIT: C, ...missing }, { load, write })).toEqual({ plugins: [] });
    expect(load).not.toHaveBeenCalled();
    expect(write.mock.calls).toEqual([["source maps not uploaded: SENTRY_ORG or SENTRY_PROJECT is not set"]]);
  });
});

describe("Spec 13.1 AC32 — a failed upload warns and never fails the build", () => {
  it("prints the failure and returns", () => {
    const write = vi.fn();
    expect(() => uploadWarning({}, write)(new Error("403 Forbidden"))).not.toThrow();
    expect(write.mock.calls).toEqual([["source maps not uploaded: 403 Forbidden"]]);
  });

  it("is a GitHub warning annotation under GitHub Actions", () => {
    const write = vi.fn();
    uploadWarning({ GITHUB_ACTIONS: "true" }, write)(new Error("403 Forbidden"));
    expect(write.mock.calls).toEqual([["::warning::source maps not uploaded: 403 Forbidden"]]);
  });

  it("never prints the token, even when the error's message holds it", () => {
    const write = vi.fn();
    uploadWarning({ SENTRY_AUTH_TOKEN: "sntrys_a.b+c*" }, write)(new Error("bad token sntrys_a.b+c* (401), sntrys_a.b+c*"));
    expect(write.mock.calls).toEqual([["source maps not uploaded: bad token [token] (401), [token]"]]);
  });

  it("the default writes one line to stderr", () => {
    const err = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      uploadWarning({})(new Error("timeout"));
      expect(err.mock.calls).toEqual([["source maps not uploaded: timeout\n"]]);
    } finally {
      err.mockRestore();
    }
  });
});

describe("Spec 13.1 AC30 / AC31 — the guard fails a build that would serve a map, the token or the wrong release", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  const TOKEN = "sntrys_a.b+c*";
  const meta = (commit: string) => `<!doctype html><html><head><meta name="sin-commit" content="${commit}" /></head></html>`;
  function dist(files: Record<string, string>): string {
    const dir = mkdtempSync(join(tmpdir(), "sin-guard-"));
    dirs.push(dir);
    for (const [name, text] of Object.entries({ "index.html": meta(C), ...files })) {
      mkdirSync(dirname(join(dir, name)), { recursive: true });
      writeFileSync(join(dir, name), text);
    }
    return dir;
  }
  function run(outDir: string): void {
    const guard = sinBuildGuard({ token: TOKEN, release: C }) as Plugin & {
      configResolved: (config: { root: string; build: { outDir: string } }) => void;
      writeBundle: { order: string; sequential: boolean; handler: () => void };
    };
    guard.configResolved({ root: "/", build: { outDir } });
    guard.writeBundle.handler();
  }

  it("runs last, once every other plugin has written: enforce post, a sequential writeBundle with order post", () => {
    // Rollup runs a sequential writeBundle only after every earlier one (the upload, the static copy) has settled, and
    // not at all when one of them failed, so a failed build shows its own error.
    const guard = sinBuildGuard({ token: TOKEN, release: C }) as Plugin & { writeBundle: { order: string; sequential: boolean } };
    expect(guard.name).toBe("sin-build-guard");
    expect(guard.enforce).toBe("post");
    expect(guard.writeBundle.order).toBe("post");
    expect(guard.writeBundle.sequential).toBe(true);
  });

  it("has no closeBundle, which Rollup also calls after a failed build and would hide that build's own error", () => {
    const guard = sinBuildGuard({ token: TOKEN, release: C });
    expect(guard).not.toHaveProperty("closeBundle");
    expect(guard.apply).toBe("build");
  });

  it("passes a clean build: the worker's own comment and a debug id line", () => {
    const outDir = dist({
      "auth0-spa-js.worker.production.js": "x;\n//# sourceMappingURL=auth0-spa-js.worker.production.js.map",
      "assets/index-abc123.js": "x;\n//# debugId=0b7e0c3a-1f2d-4c5e-9a8b-7c6d5e4f3a2b",
    });
    expect(() => run(outDir)).not.toThrow();
  });

  it.each([
    ["a .map file", { "assets/index-abc123.js.map": "{}" }, /index-abc123\.js\.map/],
    ["a map comment line in JS", { "assets/index-abc123.js": "x;\n//# sourceMappingURL=index-abc123.js.map" }, /sourceMappingURL/],
    ["the token inside a chunk", { "assets/index-abc123.js": `const t="${TOKEN}";` }, /upload token/],
    ["a sin-commit meta that isn't the release", { "index.html": meta("f".repeat(40)) }, /sin-commit/],
  ])("throws for %s", (_what, files, message) => {
    expect(() => run(dist(files))).toThrow(message);
  });

  it("never names the token's value in its error", () => {
    expect(() => run(dist({ "assets/a.js": `t="${TOKEN}"` }))).toThrow(expect.objectContaining({ message: expect.not.stringContaining(TOKEN) }));
  });

  it("one run with three problems throws once, naming all three", () => {
    const outDir = dist({
      "assets/a.js.map": "{}",
      "assets/b.js": "x;\n//# sourceMappingURL=b.js.map",
      "assets/c.js": `t="${TOKEN}"`,
    });
    let thrown: unknown;
    try {
      run(outDir);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(Error);
    const message = (thrown as Error).message;
    expect(message).toContain(join("assets", "a.js.map"));
    expect(message).toContain(join("assets", "b.js"));
    expect(message).toContain(join("assets", "c.js"));
  });
});

describe("Spec 13.1 AC31 — vite.config.ts takes the commit and the plugins from here, and reads neither name itself", () => {
  const config = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "vite.config.ts"), "utf8");

  it("stamps the meta with buildCommit and adds the plugins from sentryBuildPlugins", () => {
    expect(config).toContain("commitMeta(buildCommit(process.env))");
    expect(config).toContain("sentryBuildPlugins(process.env)");
  });

  it("names neither SIN_COMMIT nor RENDER_GIT_COMMIT", () => {
    expect(config).not.toMatch(/RENDER_GIT_COMMIT|SIN_COMMIT/);
  });
});
