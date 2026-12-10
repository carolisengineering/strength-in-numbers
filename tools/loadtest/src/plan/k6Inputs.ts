import { NONCE, readNonce } from "./lifters.ts";
import type { RunType, Schedule } from "./schedule.ts";

/**
 * The seven environment variables the CLI (`src/node/run.ts`) hands k6 and the k6 script (`k6/run.ts`) reads, written
 * and read here so the two sides can't drift. Every one is required: k6 started without the CLI stops at init, naming
 * the first one missing (minor 580's rule, for all seven). The lifter variables stay with `lifterEnv` /
 * `readLifterCount` / `lifterOrAbort` (they hold tokens).
 */
export const K6_INPUT_VARS = {
  nonce: NONCE,
  target: "LOADTEST_TARGET",
  baseUrl: "LOADTEST_BASE_URL",
  type: "LOADTEST_TYPE",
  push: "LOADTEST_PUSH",
  schedule: "LOADTEST_SCHEDULE",
  summaryPath: "LOADTEST_SUMMARY_PATH",
} as const;

export interface K6Inputs {
  nonce: number;
  target: string;
  baseUrl: string;
  type: RunType;
  push: number;
  schedule: Schedule;
  summaryPath: string;
}

const RUN_TYPES: readonly RunType[] = ["gym", "push", "burst"];

export function writeK6Inputs(inputs: K6Inputs): Record<string, string> {
  return {
    [K6_INPUT_VARS.nonce]: String(inputs.nonce),
    [K6_INPUT_VARS.target]: inputs.target,
    [K6_INPUT_VARS.baseUrl]: inputs.baseUrl,
    [K6_INPUT_VARS.type]: inputs.type,
    [K6_INPUT_VARS.push]: String(inputs.push),
    [K6_INPUT_VARS.schedule]: JSON.stringify(inputs.schedule),
    [K6_INPUT_VARS.summaryPath]: inputs.summaryPath,
  };
}

function required(env: Record<string, string | undefined>, name: string): string {
  const value = env[name];
  if (value === undefined || value === "") throw new Error(`${name} is missing`);
  return value;
}

const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

function readSchedule(env: Record<string, string | undefined>): Schedule {
  const name = K6_INPUT_VARS.schedule;
  let parsed: unknown;
  try {
    parsed = JSON.parse(required(env, name));
  } catch (err) {
    if (err instanceof Error && err.message.startsWith(name)) throw err;
    throw new Error(`${name} is not valid JSON`);
  }
  const s = (typeof parsed === "object" && parsed !== null ? parsed : {}) as Partial<Record<keyof Schedule, unknown>>;
  // Minor 860: what k6 itself would refuse, or run with no thresholds, is refused here first.
  const stagesOk =
    Array.isArray(s.stages) &&
    s.stages.length > 0 &&
    s.stages.every((st: unknown) => {
      const t = (typeof st === "object" && st !== null ? st : {}) as Record<string, unknown>;
      return (
        isNumber(t.lifters) && Number.isInteger(t.lifters) && t.lifters >= 1 && isNumber(t.rampS) && t.rampS >= 0 && isNumber(t.holdS) && t.holdS >= 0
      );
    });
  if (!isNumber(s.warmupS) || s.warmupS < 0 || !isNumber(s.pushFactor) || s.pushFactor < 1 || !stagesOk) {
    throw new Error(`${name} is not a schedule (warmupS, pushFactor, stages)`);
  }
  return parsed as Schedule;
}

/** k6's side: every input, or a refusal naming the first variable that is missing or malformed. */
export function readK6Inputs(env: Record<string, string | undefined>): K6Inputs {
  const nonce = readNonce(env);
  const target = required(env, K6_INPUT_VARS.target);
  const baseUrl = required(env, K6_INPUT_VARS.baseUrl);
  const type = required(env, K6_INPUT_VARS.type);
  if (!(RUN_TYPES as readonly string[]).includes(type)) {
    throw new Error(`${K6_INPUT_VARS.type} is not one of ${RUN_TYPES.join(", ")}`);
  }
  const rawPush = required(env, K6_INPUT_VARS.push);
  const push = Number(rawPush);
  // The CLI writes 1 for gym and burst runs and a factor above 1 for a push run.
  if (!Number.isFinite(push) || push < 1) throw new Error(`${K6_INPUT_VARS.push} is not a factor of at least 1`);
  const schedule = readSchedule(env);
  // Minor 861: k6 reads only LOADTEST_PUSH; the CLI writes the same factor to both.
  if (schedule.pushFactor !== push) throw new Error(`${K6_INPUT_VARS.push} and the schedule's pushFactor differ`);
  const summaryPath = required(env, K6_INPUT_VARS.summaryPath);
  return { nonce, target, baseUrl, type: type as RunType, push, schedule, summaryPath };
}
