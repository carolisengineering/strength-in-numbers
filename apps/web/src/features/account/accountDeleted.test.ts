import { describe, expect, it } from "vitest";

import { ApiError } from "../../api/problem";
import { isSessionEnded } from "./accountDeleted";
import { blankProblem, networkError } from "../../test/problems";

describe("12 AC10 — a session that is ending shows no notice", () => {
  it("a second 401 is an ended session", () => {
    expect(isSessionEnded(blankProblem(401, { requestId: "req-1" }))).toBe(true);
  });
  it("a lost-session token failure (status 0, not a network error) is an ended session", () => {
    expect(isSessionEnded(ApiError.sessionExpired("req-1", undefined))).toBe(true);
  });
  it("offline, a 500 and a non-ApiError are not", () => {
    expect(isSessionEnded(networkError({ requestId: "req-1" }))).toBe(false);
    expect(isSessionEnded(blankProblem(500, { requestId: "req-1" }))).toBe(false);
    expect(isSessionEnded(new Error("x"))).toBe(false);
  });
});
