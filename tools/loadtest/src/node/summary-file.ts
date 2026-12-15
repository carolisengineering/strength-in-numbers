import { existsSync, readFileSync, rmSync } from "node:fs";

/**
 * Spec 16 — read k6's summary file once and remove it. `undefined` when k6 wrote none, or when the file can't be
 * parsed (k6 killed mid-write leaves it empty); refactor 2 PR 4a §2.3: the second says so, since both read as "no
 * measured step" in the result.
 */
export function readSummaryFile(file: string, log: (line: string) => void): unknown {
  if (!existsSync(file)) return undefined;
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    log("k6's summary file couldn't be read; the result is marked incomplete");
    return undefined;
  } finally {
    rmSync(file, { force: true });
  }
}
