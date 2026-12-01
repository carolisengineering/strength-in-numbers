import { afterEach, describe, expect, it, vi } from "vitest";
import { percentile, timeRuns } from "../../scripts/lib/bench.js";
import { FULL_SHA } from "../../scripts/lib/commit-sha.js";
import { requireEnv } from "../../scripts/lib/require-env.js";

/** Refactor PR 4 — the pieces the benches and the CI scripts each wrote out, one definition each. */

/** The formula each bench used, copied as it was (over a sorted array). */
const benchFormula = (t: number[], p: number) => t[Math.min(t.length - 1, Math.ceil((p / 100) * t.length) - 1)]!;

describe("percentile", () => {
  it("gives what each bench's own formula gave, over the sorted samples", () => {
    const samples = [5, 1, 3, 2, 4];
    const sorted = [...samples].sort((a, b) => a - b);
    for (const p of [50, 95, 99]) expect(percentile(samples, p)).toBe(benchFormula(sorted, p));
    expect(percentile(samples, 50)).toBe(3);
    expect(percentile(samples, 95)).toBe(5);
  });

  it("leaves the caller's samples in their order", () => {
    const samples = [5, 1, 3];
    percentile(samples, 50);
    expect(samples).toEqual([5, 1, 3]);
  });
});

describe("timeRuns", () => {
  it("runs fn n times in order, passing the run index, and returns one sample per run", async () => {
    const seen: number[] = [];
    const samples = await timeRuns(3, async (r) => {
      seen.push(r);
    });
    expect(seen).toEqual([0, 1, 2]);
    expect(samples).toHaveLength(3);
    for (const s of samples) expect(s).toBeGreaterThanOrEqual(0);
  });

  it("measures with performance.now around each call", async () => {
    const now = vi.spyOn(performance, "now");
    now.mockReturnValueOnce(10).mockReturnValueOnce(14).mockReturnValueOnce(20).mockReturnValueOnce(27);
    expect(await timeRuns(2, async () => {})).toEqual([4, 7]);
    now.mockRestore();
  });
});

describe("requireEnv", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env.SCRIPTS_LIB_TEST_VAR;
  });

  it("returns a set value", () => {
    process.env.SCRIPTS_LIB_TEST_VAR = "v";
    expect(requireEnv("smoke", "SCRIPTS_LIB_TEST_VAR")).toBe("v");
  });

  it("prints `<tool>: missing env <name>` and exits 1 when unset or empty", () => {
    const err = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const exit = vi.spyOn(process, "exit").mockImplementation((() => {
      throw new Error("exit");
    }) as never);
    expect(() => requireEnv("release-gate", "SCRIPTS_LIB_TEST_VAR")).toThrow("exit");
    process.env.SCRIPTS_LIB_TEST_VAR = "";
    expect(() => requireEnv("wait-for-api-commit", "SCRIPTS_LIB_TEST_VAR")).toThrow("exit");
    expect(err.mock.calls).toEqual([
      ["release-gate: missing env SCRIPTS_LIB_TEST_VAR\n"],
      ["wait-for-api-commit: missing env SCRIPTS_LIB_TEST_VAR\n"],
    ]);
    expect(exit.mock.calls).toEqual([[1], [1]]);
  });
});

describe("FULL_SHA", () => {
  it("matches 40 lower-case hex and nothing else", () => {
    expect(FULL_SHA.test("a".repeat(40))).toBe(true);
    expect(FULL_SHA.test("a".repeat(39))).toBe(false);
    expect(FULL_SHA.test("a".repeat(41))).toBe(false);
    expect(FULL_SHA.test("A".repeat(40))).toBe(false);
    expect(FULL_SHA.test("g".repeat(40))).toBe(false);
  });
});
