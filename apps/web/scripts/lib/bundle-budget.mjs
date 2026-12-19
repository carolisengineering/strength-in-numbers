/**
 * Spec 13.1 AC27 / §6.2: the size of the JavaScript a lifter downloads. `gzipTotal` sums the gzip size (level 9) of
 * every `.js` file directly in a folder (the build's `dist/assets`); `checkBudget` compares it with
 * `bundle-budget.json`'s `max_gzip_bytes`.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

const kib = (bytes) => `${(bytes / 1024).toFixed(2)} KiB`;

export function gzipTotal(dir) {
  const files = readdirSync(dir).filter((name) => name.endsWith(".js") && statSync(join(dir, name)).isFile());
  if (files.length === 0) throw new Error(`no .js file in ${dir}: build the web first`);
  return files.reduce((sum, name) => sum + gzipSync(readFileSync(join(dir, name)), { level: 9 }).length, 0);
}

export function checkBudget(total, budget) {
  if (total <= budget.max_gzip_bytes) return null;
  return (
    `the built JavaScript is ${kib(total)} gzipped, over the budget of ${kib(budget.max_gzip_bytes)}; ` +
    "if this growth is intended, run `pnpm --filter @sin/web run assert:bundle-budget --record`"
  );
}

/** AC27: Sentry may add at most 30 KiB (gzip) over `before_sentry_gzip_bytes`. */
export const SENTRY_GROWTH_LIMIT = 30 * 1024;

/**
 * What `--record` prints beside the new size: how far it is above the pre-Sentry baseline, and a warning past AC27's
 * 30 KiB. That growth includes every feature since, so it is a warning, not a refusal: past it, check whether
 * Sentry's own share grew (an SDK upgrade), which is a question for Spec 13.1 §6.2 (option D), not a `--record`.
 */
export function recordNote(total, budget) {
  const growth = total - budget.before_sentry_gzip_bytes;
  const line = `${kib(growth)} over before_sentry_gzip_bytes`;
  if (growth <= SENTRY_GROWTH_LIMIT) return line;
  return (
    `${line}. WARNING: past AC27's 30 KiB. If Sentry's own share grew (an SDK upgrade), stop: ` +
    "that is a question for Spec 13.1 §6.2 (option D), not a --record"
  );
}
