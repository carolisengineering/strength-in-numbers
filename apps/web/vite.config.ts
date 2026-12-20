import { fileURLToPath } from "node:url";

import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { viteStaticCopy } from "vite-plugin-static-copy";

import { buildCommit, sentryBuildPlugins } from "./build/sentryBuild";
import { commitMeta } from "./src/build/commitMeta";

// Auth0's refresh-token web worker, self-hosted so the production CSP can keep
// `script-src 'self'` with no `blob:` / `worker-src` relaxation (Spec 04.0
// §6.3 / §6.6 / AC8). The SDK ships this file; we copy it to the dist root and
// the Auth0 provider is pointed at `/auth0-spa-js.worker.production.js`.
const auth0Worker = fileURLToPath(
  import.meta.resolve(
    "@auth0/auth0-spa-js/dist/auth0-spa-js.worker.production.js",
  ),
);

export default defineConfig(async () => {
  // Spec 13.1 Phase C: nothing without SENTRY_AUTH_TOKEN; with it, hidden maps uploaded under the commit and a guard.
  const sentry = await sentryBuildPlugins(process.env);
  return {
    // Spec 13.1 Phase B: the Sentry SDK's own debug logging and tracing code is left out of the build.
    define: { __SENTRY_DEBUG__: "false", __SENTRY_TRACING__: "false" },
    plugins: [
      react(),
      viteStaticCopy({
        targets: [{ src: auth0Worker, dest: "." }],
      }),
      // Spec 06.3 §6.3 — the e2e job waits until the deployed stamp is the pushed SHA. Spec 15 AC19 and Spec 13.1
      // AC31: buildCommit is the one source of the commit, for this meta and the uploaded release alike.
      commitMeta(buildCommit(process.env)),
      ...sentry.plugins,
    ],
    build: {
      // Emit no inline module-preload polyfill script, so `index.html` carries no
      // inline <script> and the CSP needs no hash or `unsafe-inline` (§6.6, AC1).
      modulePreload: { polyfill: false },
      // The single app chunk (React + Router + Auth0 SDK + TanStack Query + core)
      // is ~640 kB minified. That is expected for an SPA shell and stays one
      // hashed same-origin module script (CSP-clean); lift the advisory so CI
      // logs stay clean. Revisit with route-level code-splitting in a later spec.
      chunkSizeWarningLimit: 900,
      // Never inline a font as a data: URL: the CSP's font-src is 'self' only (Spec 17.0 §6.4, AC11).
      assetsInlineLimit: (filePath: string) => (filePath.endsWith(".woff2") ? false : undefined),
      // Spec 13.1 Phase C: hidden maps only when they are uploaded, and Sentry's plugin never writes them to dist.
      ...(sentry.sourcemap ? { sourcemap: sentry.sourcemap } : {}),
    },
  };
});
