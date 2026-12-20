// Spec 13.1 Phase C (AC30): nothing served may be a source map or link to one. assert-build-output.mjs checks every
// build with these rules, and the build's own guard (apps/web/build/sentryBuild.ts) checks a build that uploads maps,
// so the two lists can't drift apart.
import { readdirSync, readFileSync } from "node:fs";
import { basename, join, relative } from "node:path";

// A source-map comment line. The Auth0 SDK's code holds the same text mid-line, which this never matches.
export const SOURCE_MAP_COMMENT = /^\/\/[#@] sourceMappingURL=/m;

// Copied as-is from the Auth0 package, ending with a link to a map that is never shipped (it 404s). Stripping it would
// change the build without a token, so it is exempt by exact name. A `.map` of that name still fails.
export const MAP_COMMENT_EXEMPT = new Set(["auth0-spa-js.worker.production.js"]);

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(path));
    else out.push(path);
  }
  return out;
}

/** Every `.map` file under `dir`, and every `.js` or `.html` file with a map comment line that isn't exempt. */
export function sourceMapProblems(dir) {
  const problems = [];
  for (const path of walk(dir)) {
    const name = relative(dir, path);
    if (path.endsWith(".map")) problems.push(`${name}: a source map file`);
    else if (/\.(?:js|html)$/.test(path) && !MAP_COMMENT_EXEMPT.has(basename(path))) {
      if (SOURCE_MAP_COMMENT.test(readFileSync(path, "utf8"))) problems.push(`${name}: a sourceMappingURL comment line`);
    }
  }
  return problems;
}
