/**
 * AC1 build-output assertion (Spec 04.0 §2 / §6.6 / §10). Run after
 * `pnpm --filter @sin/web run build`:
 *
 *   node apps/web/scripts/assert-build-output.mjs
 *
 * Asserts that `apps/web/dist/`:
 *   1. `index.html` contains no inline <script>/<style> and no inline event
 *      handler attributes, and references only hashed, same-origin assets.
 *   2. ships the self-hosted Auth0 worker at `/auth0-spa-js.worker.production.js`.
 *   3. bundled `@sin/core` (no unresolved / externalised import of it survives
 *      into the emitted JS).
 *   4. carries the Spec 06.3 `sin-commit` meta stamp (`index.html`, check 1e).
 *   5. self-hosts the Instrument Sans woff2 under a content hash, inlines no font as a `data:` URL, loads
 *      nothing from another origin, and preloads the hashed font (Spec 17.0 AC11).
 *   6. carries no trace of the screenshot harness's fake Auth0 module (Spec 17.0 AC19).
 *   7. serves no source map and no source-map comment line, apart from the copied Auth0 worker's own
 *      (Spec 13.1 AC30; the rules are scripts/lib/source-map-rules.mjs, shared with the build's guard).
 *
 * Any failure exits non-zero.
 */
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { makeChecker } from "./lib/checker.mjs";
import { sourceMapProblems } from "./lib/source-map-rules.mjs";

const DIST = join(dirname(fileURLToPath(import.meta.url)), "..", "dist");

const checker = makeChecker("assert-build-output");
const assert = checker.check;

// ── 0. dist exists ──────────────────────────────────────────────────────────
const indexPath = join(DIST, "index.html");
if (!existsSync(indexPath)) {
  process.stderr.write(
    `assert-build-output: FAIL — ${indexPath} not found (run \`pnpm --filter @sin/web run build\` first)\n`,
  );
  process.exit(1);
}
const html = readFileSync(indexPath, "utf8");

// ── 1a. no inline <script> (every <script> must have a src and an empty body) ─
const scriptTags = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
assert(scriptTags.length > 0, "index.html has at least one <script> tag");
for (const [, attrs, body] of scriptTags) {
  assert(/\bsrc\s*=/.test(attrs), `<script> tag has a src attribute (attrs: ${attrs.trim()})`);
  assert(body.trim() === "", "<script> tag has no inline body");
}
assert(
  !/<script\b[^>]*\/\s*>/i.test(html),
  "no self-closing <script/> shorthand (HTML parses it as an open tag, so it can swallow following markup as an inline body)",
);

// ── 1b. no inline <style> ──────────────────────────────────────────────────
assert(!/<style\b/i.test(html), "index.html has no inline <style> tag");

// ── 1c. no inline event-handler attributes (onload=, onclick=, …) ──────────
assert(
  !/\son[a-z]+\s*=\s*["']/i.test(html),
  "index.html has no inline on*= event-handler attributes",
);

// ── 1d. every asset ref is same-origin and (under /assets/) content-hashed ──
const refs = [...html.matchAll(/(?:src|href)\s*=\s*["']([^"']+)["']/gi)].map(
  (m) => m[1],
);
for (const ref of refs) {
  if (ref.startsWith("data:")) continue; // inline data URI (e.g. favicon) is fine
  assert(
    ref.startsWith("/") && !ref.startsWith("//"),
    `asset ref is a same-origin absolute path: ${ref}`,
  );
  if (/^\/assets\/.+\.(?:js|css)$/.test(ref)) {
    assert(
      /-[\w-]{6,}\.(?:js|css)$/.test(ref),
      `asset under /assets/ is content-hashed: ${ref}`,
    );
  }
}

// ── 1e. the sin-commit stamp is present (Spec 06.3 AC8) ───────────────────
assert(
  /<meta name="sin-commit" content="(dev|[0-9a-f]{7,40})" \/>/i.test(html),
  'index.html carries <meta name="sin-commit"> (dev or a hex commit)',
);

// ── 2. the self-hosted Auth0 refresh-token worker is present at the root ────
assert(
  existsSync(join(DIST, "auth0-spa-js.worker.production.js")),
  "dist/auth0-spa-js.worker.production.js exists (self-hosted refresh worker, AC8)",
);

// ── 3. @sin/core was bundled, not left as an unresolved / external import ───
function walkJs(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkJs(p));
    else if (entry.name.endsWith(".js")) out.push(p);
  }
  return out;
}
const jsFiles = walkJs(DIST);
assert(jsFiles.length > 0, "dist contains at least one emitted .js chunk");
const leaks = jsFiles.filter((f) => readFileSync(f, "utf8").includes("@sin/core"));
assert(
  leaks.length === 0,
  leaks.length === 0
    ? "no emitted chunk carries an unresolved `@sin/core` import"
    : `emitted chunks still import "@sin/core": ${leaks.join(", ")}`,
);

// ── 5. the font is self-hosted and CSP-clean (Spec 17.0 AC11) ─────────────────
const assetsDir = join(DIST, "assets");
const assetNames = existsSync(assetsDir) ? readdirSync(assetsDir) : [];
const fontFile = assetNames.find((n) => /^InstrumentSans-roman-latin-[\w-]+\.woff2$/.test(n));
assert(Boolean(fontFile), "dist/assets carries the content-hashed Instrument Sans woff2");
const cssFiles = assetNames.filter((n) => n.endsWith(".css")).map((n) => readFileSync(join(assetsDir, n), "utf8"));
assert(cssFiles.length > 0, "dist/assets carries the built stylesheet");
assert(cssFiles.every((c) => !/url\(\s*["']?data:font|url\(\s*["']?data:[^)]*woff/i.test(c)), "no built stylesheet inlines a font as a data: URL (font-src is 'self')");
assert(cssFiles.every((c) => !/url\(\s*["']?(https?:)?\/\//i.test(c)), "no built stylesheet loads anything from another origin");
const preload = html.match(/<link\b[^>]*rel="preload"[^>]*>/i)?.[0] ?? "";
assert(
  Boolean(fontFile) && preload.includes(`/assets/${fontFile}`) && /\bcrossorigin\b/.test(preload) && /as="font"/.test(preload),
  "index.html preloads the hashed font (as=font, crossorigin)",
);

// ── 6. the screenshot harness's fake Auth0 never reaches production (Spec 17.0 AC19) ──
const HARNESS_MARKER = "sin-screens-harness-fake-auth";
const harnessLeaks = jsFiles.filter((f) => readFileSync(f, "utf8").includes(HARNESS_MARKER));
assert(
  harnessLeaks.length === 0,
  harnessLeaks.length === 0
    ? "no emitted chunk carries the screenshot harness's fake-auth marker (Spec 17.0 AC19)"
    : `the screenshot harness's fake Auth0 module leaked into: ${harnessLeaks.join(", ")}`,
);

// ── 7. no source map, and no link to one, is served (Spec 13.1 AC30) ─────────
const mapProblems = sourceMapProblems(DIST);
assert(
  mapProblems.length === 0,
  mapProblems.length === 0
    ? "dist serves no source map and no sourceMappingURL comment line (the Auth0 worker's own is exempt)"
    : `dist would serve a source map or a link to one: ${mapProblems.join("; ")}`,
);

process.exit(checker.failed ? 1 : 0);
