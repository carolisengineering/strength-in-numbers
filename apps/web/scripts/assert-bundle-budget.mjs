/**
 * Spec 13.1 AC27 (§6.2's size gate). Run after `pnpm --filter @sin/web run build`:
 *
 *   node apps/web/scripts/assert-bundle-budget.mjs            # fails above bundle-budget.json's max_gzip_bytes
 *   node apps/web/scripts/assert-bundle-budget.mjs --record   # writes measured_gzip_bytes, and max as that + 2 KiB
 *
 * `--record` never changes `before_sentry_gzip_bytes`, the size measured on `main` before the Sentry client, and it
 * says how far the new size is above it, with a warning past AC27's 30 KiB.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkBudget, gzipTotal, recordNote } from "./lib/bundle-budget.mjs";
import { makeChecker } from "./lib/checker.mjs";

const WEB = join(dirname(fileURLToPath(import.meta.url)), "..");
const BUDGET = join(WEB, "bundle-budget.json");
const SLACK = 2048;

const checker = makeChecker("assert-bundle-budget");
let total;
try {
  total = gzipTotal(join(WEB, "dist", "assets"));
} catch (error) {
  checker.check(false, error instanceof Error ? error.message : String(error));
  process.exit(1);
}
const budget = JSON.parse(readFileSync(BUDGET, "utf8"));

if (process.argv.includes("--record")) {
  const next = { ...budget, measured_gzip_bytes: total, max_gzip_bytes: total + SLACK };
  writeFileSync(BUDGET, `${JSON.stringify(next, null, 2)}\n`);
  checker.check(true, `recorded ${total} bytes; max ${total + SLACK}; ${recordNote(total, budget)}`);
} else {
  const problem = checkBudget(total, budget);
  checker.check(problem === null, problem ?? `the built JavaScript is ${total} bytes gzipped, within ${budget.max_gzip_bytes}`);
}
process.exit(checker.failed ? 1 : 0);
