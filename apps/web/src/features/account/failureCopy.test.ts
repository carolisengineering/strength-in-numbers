import { describe, expect, it } from "vitest";

import { deleteFailure, exportFailure } from "./failureCopy";
import { blankProblem, networkError } from "../../test/problems";

describe("12 AC9 — export failure copy", () => {
  it.each([
    ["offline", networkError({ requestId: "req-9" }), "You're offline. Connect and try again.", undefined],
    ["429 with Retry-After 1500 ms rounds up", blankProblem(429, { requestId: "req-9", retryAfterMs: 1500 }), "Too many downloads. Try again in 2 seconds.", undefined],
    ["429 with Retry-After 1000 ms is singular", blankProblem(429, { requestId: "req-9", retryAfterMs: 1000 }), "Too many downloads. Try again in 1 second.", undefined],
    ["429 without Retry-After", blankProblem(429, { requestId: "req-9" }), "Too many downloads. Try again in a minute.", undefined],
    ["5xx", blankProblem(503, { requestId: "req-9" }), "Couldn't prepare your data.", "req-9"],
    ["non-ApiError (saveBlob threw)", new Error("blocked"), "Couldn't prepare your data.", undefined],
  ])("%s", (_n, error, text, requestId) => {
    expect(exportFailure(error)).toEqual(requestId ? { text, requestId } : { text });
  });

  it("never echoes the response body or an error message", () => {
    const out = exportFailure(blankProblem(500, { requestId: "req-9", detail: "secret@example.com", title: "leak" }));
    expect(JSON.stringify(out)).not.toMatch(/secret|leak/);
  });
});

describe("12 AC19 — delete failure copy", () => {
  it.each([
    ["offline", networkError({ requestId: "req-9" }), "You're offline. Connect and try again.", undefined],
    ["429", blankProblem(429, { requestId: "req-9", retryAfterMs: 3000 }), "Too many attempts. Try again in 3 seconds.", undefined],
    ["other", blankProblem(500, { requestId: "req-9" }), "Couldn't delete your account.", "req-9"],
  ])("%s", (_n, error, text, requestId) => {
    expect(deleteFailure(error)).toEqual(requestId ? { text, requestId } : { text });
  });
});
