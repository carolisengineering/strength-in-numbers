import { describe, expect, it } from "vitest";

import { ApiError } from "../api";
import { asProblemResponse } from "./hevySendFakes";
import { PROBLEM_BASE } from "./problemBase";

// Every web source and test file, and the screens harness's scripts (its fake API answers as the API would), this
// scan excepted (it names the wrong base on purpose).
const sources = import.meta.glob(["../**/*.ts", "../**/*.tsx", "../../scripts/**/*.mjs", "!./problemBase.scan.test.ts"], {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

const apiProblem = import.meta.glob("../../../api/src/errors/problem.ts", { query: "?raw", import: "default", eager: true }) as Record<string, string>;

const WRONG_BASE = "api.strengthinnumbers.app/problems";

describe("refactor fix PR — every web file uses the API's problem base", () => {
  it("no file builds a problem type on the API's host name", () => {
    // The scan reads something from both trees, so a moved file can't make it pass on nothing.
    expect(Object.keys(sources).some((path) => path.endsWith("/workoutFake.ts"))).toBe(true);
    // The screens harness's fake API (17.0 AC19 forbids naming its folder here, so match the file name only).
    expect(Object.keys(sources).some((path) => path.endsWith("/capture.mjs"))).toBe(true);
    const wrong = Object.entries(sources)
      .filter(([, source]) => source.includes(WRONG_BASE))
      .map(([path]) => path)
      .sort();
    expect(wrong).toEqual([]);
  });

  it("the Hevy link fake answers with the API's full problem type, not the bare slug", async () => {
    const error = new ApiError({ status: 429, type: `${PROBLEM_BASE}rate-limited`, title: "Too many", requestId: "req" });
    const body = (await asProblemResponse(error).json()) as { type: string };
    expect(body.type).toBe(`${PROBLEM_BASE}rate-limited`);
  });

  it("PROBLEM_BASE is the API's own PROBLEM_BASE_URL", () => {
    const source = Object.values(apiProblem)[0]!;
    expect(source.match(/PROBLEM_BASE_URL = "([^"]+)"/)?.[1]).toBe(PROBLEM_BASE);
  });
});
