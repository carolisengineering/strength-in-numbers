import { describe, expect, it } from "vitest";

import { ApiError } from "../api";
import { PROBLEM_BASE } from "./problemBase";
import { apiError, problemResponse } from "./problems";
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
