// Spec 13.1 Phase C: the build's half of error tracking. With SENTRY_AUTH_TOKEN set (Render staging, deploy-prod), the
// build writes hidden source maps, Sentry's plugin uploads them under the commit and never writes them to dist, and
// sinBuildGuard fails the build if a map, a map link, the token or another release could still be served. Without a
// token nothing here changes the build, and Sentry's plugin is never imported.
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";

import type { SentryVitePluginOptions } from "@sentry/bundler-plugins/vite";
import type { Plugin, PluginOption } from "vite";

import { sourceMapProblems } from "../scripts/lib/source-map-rules.mjs";

type Env = NodeJS.ProcessEnv;
type Write = (line: string) => void;
type SentryVitePlugin = (options: SentryVitePluginOptions) => PluginOption;

const RELEASE_COMMIT = /^[0-9a-f]{40}$/;

const stderrLine: Write = (line) => {
  process.stderr.write(`${line}\n`);
};

/** The commit this build is of: the `sin-commit` meta's and the release's, the only place either name is read (AC31). */
export function buildCommit(env: Env): string | undefined {
  return env.SIN_COMMIT || env.RENDER_GIT_COMMIT || undefined;
}

/** The plugin's `errorHandler` (AC32): one warning naming the failure, never the token, and the build goes on. */
export function uploadWarning(env: Env, write: Write = stderrLine): (err: Error) => void {
  return (err) => {
    const token = env.SENTRY_AUTH_TOKEN;
    let message = String(err?.message ?? err);
    if (token) message = message.split(token).join("[token]");
    write(`${env.GITHUB_ACTIONS === "true" ? "::warning::" : ""}source maps not uploaded: ${message}`);
  };
}

function filesUnder(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...filesUnder(path));
    else out.push(path);
  }
  return out;
}

/**
 * Runs once every other plugin has written the output and fails the build when it could serve a source map or a link
 * to one (the rules assert-build-output.mjs shares), the upload token, or a `sin-commit` that isn't the uploaded
 * release. A sequential `writeBundle` with order post starts only after every earlier `writeBundle` (the upload, the
 * static copy) has settled, and never after one failed; `closeBundle` would also run after a failed build, find no
 * output, and throw over that build's own error.
 */
export function sinBuildGuard(opts: { token: string; release: string }): Plugin {
  let outDir = "";
  return {
    name: "sin-build-guard",
    apply: "build",
    enforce: "post",
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    writeBundle: {
      order: "post",
      sequential: true,
      handler() {
        const problems = sourceMapProblems(outDir);
        for (const path of filesUnder(outDir)) {
          // A plain substring search: a token's `.`, `+` or `*` mean nothing special here.
          if (readFileSync(path, "latin1").includes(opts.token)) {
            problems.push(`${relative(outDir, path)}: holds the upload token`);
          }
        }
        let html = "";
        try {
          html = readFileSync(join(outDir, "index.html"), "utf8");
        } catch {
          // reported below as a missing meta
        }
        const meta = /<meta name="sin-commit" content="([^"]*)"/.exec(html)?.[1];
        if (meta !== opts.release) {
          problems.push(`index.html: sin-commit is ${meta === undefined ? "missing" : `"${meta}"`}, not the release ${opts.release}`);
        }
        if (problems.length > 0) {
          throw new Error(`sin-build-guard: this build would serve what it must not:\n  ${problems.join("\n  ")}`);
        }
      },
    },
  };
}

/**
 * The build's Sentry plugins. No token (or `""`, a missing GitHub secret): nothing, and Sentry's plugin is never
 * loaded. A token without a 40-hex commit, or without the org or the project: nothing, and one warning. Otherwise
 * hidden maps, Sentry's plugin with exactly the design's options (§3.1), then the guard; the CLI's own telemetry is
 * turned off and its database moved to a fresh folder in `env`, which is `process.env` in the build, removed when the
 * build process exits.
 */
export async function sentryBuildPlugins(
  env: Env,
  deps: {
    load?: () => Promise<{ sentryVitePlugin: SentryVitePlugin }>;
    write?: Write;
    onExit?: (cleanup: () => void) => void;
  } = {},
): Promise<{ plugins: PluginOption[]; sourcemap?: "hidden" }> {
  const token = env.SENTRY_AUTH_TOKEN;
  if (!token) return { plugins: [] };
  const write = deps.write ?? stderrLine;
  const release = buildCommit(env);
  if (release === undefined || !RELEASE_COMMIT.test(release)) {
    uploadWarning(env, write)(new Error("no release commit"));
    return { plugins: [] };
  }
  // An empty GitHub variable arrives as "". Sentry's plugin would then give up with only its own log line, so the
  // build says so the same way as any other upload it won't make (a GitHub annotation in deploy-prod).
  if (!env.SENTRY_ORG || !env.SENTRY_PROJECT) {
    uploadWarning(env, write)(new Error("SENTRY_ORG or SENTRY_PROJECT is not set"));
    return { plugins: [] };
  }
  // The plugin's `telemetry: false` doesn't reach the `sentry` CLI it runs, which sends its own telemetry unless told
  // not to, and which would otherwise open (and may rewrite) the developer's own ~/.config/sentry database. Both are
  // read when the CLI runs, so they are set before the plugin is even loaded.
  env.SENTRY_CLI_NO_TELEMETRY = "1";
  if (!env.SENTRY_CONFIG_DIR) {
    const dir = mkdtempSync(join(tmpdir(), "sin-sentry-cli-"));
    env.SENTRY_CONFIG_DIR = dir;
    const onExit = deps.onExit ?? ((cleanup) => process.once("exit", cleanup));
    onExit(() => rmSync(dir, { recursive: true, force: true }));
  }
  const load = deps.load ?? (() => import("@sentry/bundler-plugins/vite"));
  const { sentryVitePlugin } = await load();
  return {
    sourcemap: "hidden",
    plugins: [
      sentryVitePlugin({
        org: env.SENTRY_ORG,
        project: env.SENTRY_PROJECT,
        authToken: token,
        telemetry: false,
        release: { name: release, inject: false, create: true, finalize: true, setCommits: false, deploy: false },
        sourcemaps: { delete: true },
        errorHandler: uploadWarning(env, write),
      }),
      sinBuildGuard({ token, release }),
    ],
  };
}
