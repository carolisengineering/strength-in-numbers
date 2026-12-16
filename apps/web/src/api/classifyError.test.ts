import { describe, expect, it } from "vitest";

import { classifyWorkoutError } from "../features/workouts/errors";
import { classifyApiError } from "./classifyError";
import { ApiError } from "./problem";
import { apiError, blankProblem } from "../test/problems";

const api = (status: number, slug = "about:blank", errors: { path: string; message: string }[] = []) =>
  slug === "about:blank" ? blankProblem(status, { requestId: `req-${status}`, errors }) : apiError(status, slug, { requestId: `req-${status}`, errors });

const NON_409: readonly (readonly [string, unknown])[] = [
  ["network", ApiError.network("req-net", new Error("down"))],
  ["401", api(401)],
  ["404", api(404, "not-found")],
  ["422 with field errors", api(422, "validation-error", [{ path: "name", message: "Required." }])],
  ["500", api(500)],
  ["503", api(503)],
  ["400", api(400)],
  ["403", api(403, "account-deleted")],
  ["429", api(429)],
  ["session expired (status 0)", ApiError.sessionExpired("req-0", new Error("x"))],
  ["a TypeError", new TypeError("boom")],
  ["a string", "boom"],
  ["undefined", undefined],
];

describe("refactor PR 5 — classifyApiError agrees with classifyWorkoutError on every non-409 case", () => {
  it.each(NON_409)("%s", (_label, error) => {
    const generic = classifyApiError(error);
    const workouts = classifyWorkoutError(error, { op: "load-workout" });
    expect(generic.kind).toBe(workouts.kind);
    expect(generic.requestId).toBe(workouts.requestId);
    expect(generic.fieldErrors).toEqual(workouts.fieldErrors);
  });

  it("names each kind as the workouts classifier does", () => {
    expect(NON_409.map(([, e]) => classifyApiError(e).kind)).toEqual([
      "network",
      "unauthenticated",
      "not-found",
      "validation",
      "server",
      "server",
      "unknown",
      "unknown",
      // Refactor 2 PR 3a §3.3: a 429 has its own kind.
      "rate-limited",
      "unknown",
      "unknown",
      "unknown",
      "unknown",
    ]);
  });

  it("keeps the request id, and null when the error is not an ApiError", () => {
    expect(classifyApiError(api(500)).requestId).toBe("req-500");
    expect(classifyApiError(new TypeError("x")).requestId).toBeNull();
  });
});

describe("a 409 is unknown to the generic classifier; only the workouts one knows its slugs", () => {
  it.each(["workout-finished", "exercise-retired", "something-new"])("409 %s", (slug) => {
    const error = api(409, slug);
    expect(classifyApiError(error).kind).toBe("unknown");
    expect(classifyApiError(error).requestId).toBe("req-409");
  });

  it("the workouts classifier still names its slugs", () => {
    expect(classifyWorkoutError(api(409, "workout-finished")).kind).toBe("workout-finished");
    expect(classifyWorkoutError(api(409, "something-new")).kind).toBe("unknown");
  });
});
