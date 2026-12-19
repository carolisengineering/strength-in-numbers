/**
 * AC14 assertion (Spec 04.0 §10 / §11). Parses `render.yaml`, isolates the
 * `si-web-staging` static-site `/*` response headers, and asserts the strict CSP
 * + companion security headers are all present and that no CSP relaxation
 * (`unsafe-eval`, `unsafe-inline`, `blob:`) has crept in.
 *
 *   node apps/web/scripts/assert-render-yaml.mjs
 *
 * Text-based (no YAML dependency): the file is authored here, single-line CSP
 * value, so substring checks are unambiguous.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { makeChecker } from "./lib/checker.mjs";
import { sentryOriginProblems, stagingWebEnv } from "./lib/firebase-parity.mjs";
import { stagingWebBlock } from "./lib/render-yaml-block.mjs";

const RENDER_YAML = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "render.yaml",
);

const checker = makeChecker("assert-render-yaml");
const assert = checker.check;

const yaml = readFileSync(RENDER_YAML, "utf8");

// ── isolate the si-web-staging service block ───────────────────────────────
const found = stagingWebBlock(yaml);
assert(found !== null, "render.yaml defines a `si-web-staging` service");
const block = found ?? "";

assert(/\bruntime:\s*static\b/.test(block), "runtime: static");
assert(
  /\bstaticPublishPath:\s*apps\/web\/dist\b/.test(block),
  "staticPublishPath: apps/web/dist",
);
assert(
  /-\s*type:\s*rewrite[\s\S]*?source:\s*\/\*[\s\S]*?destination:\s*\/index\.html/.test(
    block,
  ),
  "SPA rewrite route /* -> /index.html (AC17)",
);

// ── the CSP header value ──────────────────────────────────────────────────
const cspMatch = block.match(
  /name:\s*Content-Security-Policy\s*\n\s*value:\s*"([^"]+)"/,
);
assert(cspMatch !== null, "a Content-Security-Policy header on the static site");
const csp = cspMatch ? cspMatch[1] : "";

const requiredDirectives = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "worker-src 'self'",
  "frame-src https://dev-gncuqvfir0wv0t4l.us.auth0.com",
  "base-uri 'none'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
];
for (const d of requiredDirectives) {
  assert(csp.includes(d), `CSP contains \`${d}\``);
}

// connect-src is exactly self + the API origin + the Auth0 domain + Hevy's API (Spec 20.0 AC13) + the Sentry DSN's
// ingest origin (Spec 13.1 AC28) — no wildcard, no bare https:, no other hevyapp.com or sentry.io origin.
const connectSrc = (csp.match(/connect-src ([^;]+)/) ?? ["", ""])[1];
const connectTokens = connectSrc.trim().split(/\s+/).filter(Boolean);
const wantConnect = [
  "'self'",
  "https://si-api-ft2f.onrender.com",
  "https://dev-gncuqvfir0wv0t4l.us.auth0.com",
  "https://api.hevyapp.com",
  "https://o4512625145413632.ingest.us.sentry.io",
];
for (const src of wantConnect) {
  assert(connectTokens.includes(src), `CSP connect-src allows ${src}`);
}
assert(
  connectTokens.length === wantConnect.length && connectTokens.every((t) => wantConnect.includes(t)),
  `CSP connect-src is exactly ${wantConnect.join(" ")}`,
);

for (const problem of sentryOriginProblems(connectTokens, stagingWebEnv(yaml, "VITE_SENTRY_DSN"))) {
  assert(false, problem);
}
assert(
  stagingWebEnv(yaml, "VITE_SENTRY_DSN") !== undefined,
  'VITE_SENTRY_DSN is a plain value (a DSN, or "" to turn tracking off; Spec 13.1)',
);

// No relaxations, anywhere in the CSP.
for (const bad of ["unsafe-eval", "unsafe-inline", "blob:"]) {
  assert(!csp.includes(bad), `CSP does NOT contain \`${bad}\``);
}

// ── companion security headers ───────────────────────────────────────────
assert(
  /name:\s*X-Content-Type-Options\s*\n\s*value:\s*nosniff\b/.test(block),
  "X-Content-Type-Options: nosniff",
);
assert(
  /name:\s*Referrer-Policy\s*\n\s*value:\s*no-referrer\b/.test(block),
  "Referrer-Policy: no-referrer",
);
assert(
  /path:\s*\/assets\/\*\s*\n\s*name:\s*Cache-Control\s*\n\s*value:[^\n]*immutable/.test(
    block,
  ),
  "immutable Cache-Control on /assets/*",
);

process.exit(checker.failed ? 1 : 0);
