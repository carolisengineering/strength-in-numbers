import { describe, expect, it } from "vitest";

import { ApiError } from "../../api";
import { reportUnexpected, type ReportOp } from "./reportUnexpected";
import { observability } from "../../test/observabilityStub";

const api = (status: number, slug = "about:blank") =>
  new ApiError({
    status,
    type: slug === "about:blank" ? slug : `https://strengthinnumbers.app/problems/${slug}`,
    title: "t",
    requestId: "req-1",
  });

describe("AC35 — reportError is for failures nobody can act on and nobody predicted (Spec 06.1 §9)", () => {
  it("reports an unrecognized problem with static { source, op } tags only", () => {
    const error = api(409, "something-new");

    reportUnexpected("create-set", error);

    expect(observability.reportError).toHaveBeenCalledTimes(1);
    expect(observability.reportError).toHaveBeenCalledWith(error, { source: "workouts", op: "create-set" });
  });

  it("reports a non-ApiError (a state the matrix does not cover)", () => {
    reportUnexpected("finish", new TypeError("boom"));
    expect(observability.reportError).toHaveBeenCalledWith(expect.any(TypeError), { source: "workouts", op: "finish" });
  });

  it.each([
    ["404", api(404, "not-found")],
    ["409 workout-finished", api(409, "workout-finished")],
    ["409 incomplete-working-sets", api(409, "incomplete-working-sets")],
    ["409 exercise-retired", api(409, "exercise-retired")],
    ["422", api(422, "validation-error")],
    ["500", api(500)],
    ["network", ApiError.network("req-1", new Error("down"))],
    ["401", api(401)],
  ])("does not report an expected failure: %s", (_label, error) => {
    reportUnexpected("create-set", error);
    expect(observability.reportError).not.toHaveBeenCalled();
  });
});

// Refactor PR 5: other features' operations report through observability/reportUnexpected with their own source;
// that file's scan checks each call against the fix PR's table.
describe("refactor fix PR — the source is the feature that owns the operation (minor 823)", () => {
  it.each(["add-section", "regroup", "create-set"] as const)("%s, a workouts operation, still reports under workouts", (op) => {
    const error = api(409, "something-new");
    reportUnexpected(op, error);
    expect(observability.reportError).toHaveBeenCalledWith(error, { source: "workouts", op });
  });
});

describe("minor 887 — a workout read never reports through the workouts reporter", () => {
  it("minor 887: load-workout and load-active are not ReportOps", () => {
    // @ts-expect-error minor 887: a workout read reports through observability/useReportedFailure
    const read: ReportOp = "load-workout";
    // @ts-expect-error minor 887: a workout read reports through observability/useReportedFailure
    const active: ReportOp = "load-active";
    expect([read, active]).toEqual(["load-workout", "load-active"]);
  });
});

describe("minor 540 — a timer mismatch is expected, not reported", () => {
  it("minor 540: Log result, live or edit, reports no 409 section-timer-mismatch", () => {
    reportUnexpected("log-result", api(409, "section-timer-mismatch"));
    reportUnexpected("log-result-edit", api(409, "section-timer-mismatch"));
    expect(observability.reportError).not.toHaveBeenCalled();
  });

  it("Review Focus 3: another 409 on log-result-edit is still reported", () => {
    const error = api(409, "something-new");
    reportUnexpected("log-result-edit", error);
    expect(observability.reportError).toHaveBeenCalledTimes(1);
    expect(observability.reportError).toHaveBeenCalledWith(error, { source: "workouts", op: "log-result-edit" });
  });
});
