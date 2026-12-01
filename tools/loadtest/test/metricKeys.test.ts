import { describe, expect, it } from "vitest";
import { RATE_LIMITED, SERVER_ERRORS, stepKeys } from "../src/plan/metricKeys.ts";

/** Refactor PR 2a — the CLI's thresholds, the report and the k6 script read their metric keys from one module. */
describe("metric keys", () => {
  it("names the two custom metrics", () => {
    expect(SERVER_ERRORS).toBe("server_errors");
    expect(RATE_LIMITED).toBe("rate_limited");
  });

  it("builds a step's three threshold keys exactly as k6 matches them", () => {
    expect(stepKeys(3)).toEqual({
      save: "http_req_duration{name:set_save,phase:measure,step:3}",
      errors: "server_errors{phase:measure,step:3}",
      limited: "rate_limited{phase:measure,step:3}",
    });
  });
});
