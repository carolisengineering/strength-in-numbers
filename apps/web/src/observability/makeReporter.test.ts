import { describe, expect, it, vi } from "vitest";

import { observability } from "../test/observabilityStub";
import { makeReporter } from "./makeReporter";

describe("refactor 2 PR 3a §3.4 — makeReporter", () => {
  it("reports under its source and the op exactly when the predicate says so", () => {
    const report = makeReporter<"a" | "b">("history", (_error, op) => op === "a");
    const error = new TypeError("x");
    report("b", error);
    expect(observability.reportError).not.toHaveBeenCalled();
    report("a", error);
    expect(observability.reportError.mock.calls).toEqual([[error, { source: "history", op: "a" }]]);
  });

  it("passes the error and the op to the predicate", () => {
    const shouldReport = vi.fn(() => false);
    const error = new Error("x");
    makeReporter<"load">("records", shouldReport)("load", error);
    expect(shouldReport).toHaveBeenCalledWith(error, "load");
  });

  it("a predicate that throws never makes the reporter throw, and the failure is reported", () => {
    const report = makeReporter<"load">("records", () => {
      throw new Error("predicate broke");
    });
    const error = new Error("x");
    expect(() => report("load", error)).not.toThrow();
    expect(observability.reportError.mock.calls).toEqual([[error, { source: "records", op: "load" }]]);
  });
});
