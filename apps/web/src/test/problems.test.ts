import { describe, expect, it } from "vitest";

import { ApiError } from "../api";
import { PROBLEM_BASE } from "./problemBase";
import { apiError, blankProblem, networkError, problemResponse } from "./problems";
import { mulberry32 } from "./prng";

describe("problemResponse", () => {
  it("answers the status with a problem+json body on the API's problem base", async () => {
    const response = problemResponse(404, "not-found");
    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toBe("application/problem+json");
    expect(await response.json()).toEqual({
      type: `${PROBLEM_BASE}not-found`,
      title: "not-found",
      status: 404,
      detail: "Test problem",
      instance: "req-fake",
    });
  });

  it("passes about:blank through, and spreads extra fields into the body", async () => {
    const errors = [{ path: "name", message: "Required" }];
    const body = await problemResponse(422, "about:blank", { errors }).json();
    expect(body.type).toBe("about:blank");
    expect(body.errors).toEqual(errors);
  });
});

describe("apiError", () => {
  it("builds the ApiError a client would throw for that status and slug", () => {
    const error = apiError(409, "hevy-claim-held");
    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(409);
    expect(error.typeUrl).toBe(`${PROBLEM_BASE}hevy-claim-held`);
    expect(error.type).toBe("hevy-claim-held");
    expect(error.title).toBe("hevy-claim-held");
    expect(error.requestId).toBe("fake");
  });
});

describe("refactor 2 PR 8a — apiError takes what hand-built errors needed", () => {
  it("is on the real problem base, with no fields beyond the defaults", () => {
    const error = apiError(409, "routine-limit");
    expect(error.typeUrl).toBe(`${PROBLEM_BASE}routine-limit`);
    expect(error.type).toBe("routine-limit");
    expect(error.detail).toBe("");
    expect(error.errors).toEqual([]);
    expect(error.retryAfterMs).toBeNull();
    expect(error.isNetworkError).toBe(false);
  });

  it("passes each option through", () => {
    const errors = [{ path: "name", message: "Required" }];
    const error = apiError(422, "validation-error", { errors, detail: "d", title: "Invalid", requestId: "req-1", retryAfterMs: 5000 });
    expect(error.errors).toEqual(errors);
    expect(error.detail).toBe("d");
    expect(error.title).toBe("Invalid");
    expect(error.requestId).toBe("req-1");
    expect(error.retryAfterMs).toBe(5000);
  });
});

describe("refactor 2 PR 8a — blankProblem: an about:blank problem", () => {
  it("defaults: about:blank, title 'Request failed', request id 'fake', no detail, not a network error", () => {
    const error = blankProblem(500);
    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(500);
    expect(error.typeUrl).toBe("about:blank");
    expect(error.type).toBe("about:blank");
    expect(error.title).toBe("Request failed");
    expect(error.requestId).toBe("fake");
    expect(error.detail).toBe("");
    expect(error.isNetworkError).toBe(false);
    expect(error.retryAfterMs).toBeNull();
  });

  it("passes each option through", () => {
    const errors = [{ path: "endedAt", message: "m" }];
    const error = blankProblem(429, { requestId: "req-429", title: "Too Many Requests", detail: "d", retryAfterMs: 30_000, errors });
    expect(error.errors).toEqual(errors);
    expect(error.requestId).toBe("req-429");
    expect(error.title).toBe("Too Many Requests");
    expect(error.detail).toBe("d");
    expect(error.retryAfterMs).toBe(30_000);
  });
});

describe("refactor 2 PR 8a — networkError: built as ApiError.network builds one", () => {
  it("defaults match ApiError.network('fake', undefined)", () => {
    const error = networkError();
    const real = ApiError.network("fake", undefined);
    for (const key of ["status", "typeUrl", "type", "title", "detail", "requestId", "isNetworkError", "retryAfterMs", "message"] as const) {
      expect(error[key]).toEqual(real[key]);
    }
    expect(error.isNetworkError).toBe(true);
    expect(error.cause).toBeUndefined();
  });

  it("passes the request id, cause and detail through", () => {
    const cause = new TypeError("Failed to fetch");
    const error = networkError({ requestId: "req-9", cause, detail: "d" });
    expect(error.requestId).toBe("req-9");
    expect(error.cause).toBe(cause);
    expect(error.detail).toBe("d");
  });
});

describe("mulberry32", () => {
  // The first values of the copy in `importFixtures.ts` before this PR, seed 1.
  it("gives today's sequence for seed 1", () => {
    const next = mulberry32(1);
    expect([next(), next(), next()]).toEqual([0.6270739405881613, 0.002735721180215478, 0.5274470399599522]);
  });

  it("is deterministic per seed", () => {
    const a = mulberry32(0x5eed);
    const b = mulberry32(0x5eed);
    expect(Array.from({ length: 5 }, a)).toEqual(Array.from({ length: 5 }, b));
  });
});
