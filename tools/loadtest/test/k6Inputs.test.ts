import { describe, expect, it } from "vitest";
import { K6_INPUT_VARS, readK6Inputs, writeK6Inputs, type K6Inputs } from "../src/plan/k6Inputs.ts";
import { burstSchedule, gymSchedule } from "../src/plan/schedule.ts";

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
    // minor 861: the CLI writes the push factor to both, so the schedule carries it too
    const push = { ...INPUTS, type: "push" as const, push: 2.5, schedule: { ...INPUTS.schedule, pushFactor: 2.5 } };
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

describe("minor 860 — a schedule k6 would refuse is refused first", () => {
  const stage = INPUTS.schedule.stages[0]!;
  it.each([
    ["no stages", { ...INPUTS.schedule, stages: [] }],
    ["lifters 0", { ...INPUTS.schedule, stages: [{ ...stage, lifters: 0 }] }],
    ["lifters 2.5", { ...INPUTS.schedule, stages: [{ ...stage, lifters: 2.5 }] }],
    ["rampS -1", { ...INPUTS.schedule, stages: [{ ...stage, rampS: -1 }] }],
    ["holdS -1", { ...INPUTS.schedule, stages: [{ ...stage, holdS: -1 }] }],
    ["warmupS -1", { ...INPUTS.schedule, warmupS: -1 }],
    ["pushFactor 0", { ...INPUTS.schedule, pushFactor: 0 }],
  ])("minor 860: %s", (_, schedule) => {
    expect(thrown(() => readK6Inputs(writeK6Inputs({ ...INPUTS, schedule })))).toBe(`${K6_INPUT_VARS.schedule} is not a schedule (warmupS, pushFactor, stages)`);
  });
});

describe("minor 861 — the push factor and the schedule's agree", () => {
  it("minor 861: a push that differs from the schedule's pushFactor is refused", () => {
    expect(thrown(() => readK6Inputs(writeK6Inputs({ ...INPUTS, type: "push", push: 2 })))).toBe(`${K6_INPUT_VARS.push} and the schedule's pushFactor differ`);
  });

  it("Review Focus 3: every schedule the CLI writes reads back", () => {
    const gym = gymSchedule([1, 2], [3, 3]);
    // The CLI's --hold-scale (run.ts scheduleFor): each hold scaled, at least 10 s.
    const scaled = { ...gym, stages: gym.stages.map((st) => ({ ...st, holdS: Math.max(10, Math.round(st.holdS * 0.05)) })) };
    const cases: K6Inputs[] = [
      { ...INPUTS, schedule: gym },
      { ...INPUTS, schedule: scaled },
      { ...INPUTS, type: "push", push: 2, schedule: gymSchedule([5], [3, 3], 2) },
      { ...INPUTS, type: "push", push: 4, schedule: gymSchedule([5], [3, 3], 4) },
      { ...INPUTS, type: "burst", schedule: burstSchedule([10, 20]) },
    ];
    for (const inputs of cases) expect(readK6Inputs(writeK6Inputs(inputs))).toEqual(inputs);
  });
});
