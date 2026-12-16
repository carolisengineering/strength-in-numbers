import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readSummaryFile } from "../src/node/summary-file.ts";

const UNREADABLE = "k6's summary file couldn't be read; the result is marked incomplete";

describe("refactor 2 PR 4a §2.3 — an unreadable k6 summary says so", () => {
  let dir: string;
  let lines: string[];
  const log = (line: string) => void lines.push(line);

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "loadtest-summary-"));
    lines = [];
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("a missing file is undefined and says nothing (k6 wrote no summary)", () => {
    expect(readSummaryFile(join(dir, ".summary.json"), log)).toBeUndefined();
    expect(lines).toEqual([]);
  });

  it("valid JSON is returned, the file removed, nothing said", () => {
    const file = join(dir, ".summary.json");
    writeFileSync(file, JSON.stringify({ metrics: { a: 1 } }));
    expect(readSummaryFile(file, log)).toEqual({ metrics: { a: 1 } });
    expect(existsSync(file)).toBe(false);
    expect(lines).toEqual([]);
  });

  it.each([
    ["text that isn't JSON", "{not json"],
    ["Review focus 5: an empty file (k6 killed mid-write)", ""],
  ])("%s is undefined, the file removed, and one line says so", (_name, text) => {
    const file = join(dir, ".summary.json");
    writeFileSync(file, text);
    expect(readSummaryFile(file, log)).toBeUndefined();
    expect(existsSync(file)).toBe(false);
    expect(lines).toEqual([UNREADABLE]);
  });
});
