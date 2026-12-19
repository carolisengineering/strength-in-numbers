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
