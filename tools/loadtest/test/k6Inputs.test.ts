import { describe, expect, it } from "vitest";
import { K6_INPUT_VARS, readK6Inputs, writeK6Inputs, type K6Inputs } from "../src/plan/k6Inputs.ts";

/** Refactor PR 2a — the CLI writes and the k6 script reads its seven inputs through one module; every one is required. */
const INPUTS: K6Inputs = {
  nonce: 123456789,
  target: "local",
  baseUrl: "http://localhost:8080",
  type: "gym",
  push: 1,
  schedule: { warmupS: 90, pushFactor: 1, stages: [{ lifters: 10, rampS: 60, holdS: 300 }] },
  summaryPath: ".summary-2026-12-01T12-00-00-000Z.json",
};

function thrown(f: () => unknown): string {
  try {
    f();
  } catch (err) {
    return (err as Error).message;
  }
  return "(did not throw)";
}

describe("writeK6Inputs", () => {
  it("writes exactly the seven variables, with the values the CLI wrote before", () => {
    expect(writeK6Inputs(INPUTS)).toEqual({
      LOADTEST_RUN_NONCE: "123456789",
      LOADTEST_TARGET: "local",
      LOADTEST_BASE_URL: "http://localhost:8080",
      LOADTEST_TYPE: "gym",
      LOADTEST_PUSH: "1",
      LOADTEST_SCHEDULE: JSON.stringify(INPUTS.schedule),
      LOADTEST_SUMMARY_PATH: ".summary-2026-12-01T12-00-00-000Z.json",
    });
    expect(Object.values(K6_INPUT_VARS).sort()).toEqual(Object.keys(writeK6Inputs(INPUTS)).sort());
  });
});

describe("readK6Inputs", () => {
  it("reads back what writeK6Inputs wrote", () => {
    expect(readK6Inputs(writeK6Inputs(INPUTS))).toEqual(INPUTS);
    const push = { ...INPUTS, type: "push" as const, push: 2.5 };
    expect(readK6Inputs(writeK6Inputs(push))).toEqual(push);
  });

  it.each(Object.values(K6_INPUT_VARS))("refuses to start without %s, naming it", (name) => {
    const env: Record<string, string | undefined> = writeK6Inputs(INPUTS);
    delete env[name];
    expect(thrown(() => readK6Inputs(env))).toContain(name);
  });

  it.each([
    ["LOADTEST_TYPE", "lift"],
    ["LOADTEST_PUSH", "abc"],
    ["LOADTEST_PUSH", "0"],
    ["LOADTEST_SCHEDULE", "not-json"],
    ["LOADTEST_SCHEDULE", "{}"],
  ])("refuses %s=%s, naming the variable", (name, value) => {
    const env: Record<string, string | undefined> = { ...writeK6Inputs(INPUTS), [name]: value };
    expect(thrown(() => readK6Inputs(env))).toContain(name);
  });
});
