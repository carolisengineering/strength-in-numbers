import { describe, expect, it } from "vitest";

import { PROBLEM_BASE } from "./problemBase";

// Every web source and test file, this scan excepted (it names the wrong base on purpose).
const sources = import.meta.glob(["../**/*.ts", "../**/*.tsx", "!./problemBase.scan.test.ts"], {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

const apiProblem = import.meta.glob("../../../api/src/errors/problem.ts", { query: "?raw", import: "default", eager: true }) as Record<string, string>;

const WRONG_BASE = "api.strengthinnumbers.app/problems";

describe("refactor fix PR — every web file uses the API's problem base", () => {
  it("no file builds a problem type on the API's host name", () => {
    const wrong = Object.entries(sources)
      .filter(([, source]) => source.includes(WRONG_BASE))
      .map(([path]) => path)
      .sort();
    expect(wrong).toEqual([]);
  });

  it("PROBLEM_BASE is the API's own PROBLEM_BASE_URL", () => {
    const source = Object.values(apiProblem)[0]!;
    expect(source.match(/PROBLEM_BASE_URL = "([^"]+)"/)?.[1]).toBe(PROBLEM_BASE);
  });
});
