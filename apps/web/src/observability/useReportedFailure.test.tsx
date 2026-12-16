import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { ApiError } from "../api/problem";
import { observability } from "../test/observabilityStub";
import { useReportedFailure } from "./useReportedFailure";
import { blankProblem } from "../test/problems";

const teapot = (requestId: string) => blankProblem(418, { requestId });

describe("refactor PR 6a — useReportedFailure", () => {
  it("reports an unknown failure once with its static tags and returns its request id", () => {
    const error = teapot("req-1");
    const { result } = renderHook(() => useReportedFailure({ error }, "records", "load-records"));
    expect(observability.reportError).toHaveBeenCalledTimes(1);
    expect(observability.reportError).toHaveBeenCalledWith(error, { source: "records", op: "load-records" });
    expect(result.current).toEqual({ requestId: "req-1" });
  });

  it("does not report again when it re-renders with the same error", () => {
    const error = teapot("req-1");
    const { rerender } = renderHook(({ e }) => useReportedFailure({ error: e }, "records", "load-records"), { initialProps: { e: error as unknown } });
    rerender({ e: error });
    rerender({ e: error });
    expect(observability.reportError).toHaveBeenCalledTimes(1);
  });

  it("reports a second time for a new error object (a refetch that failed again)", () => {
    const { rerender, result } = renderHook(({ e }) => useReportedFailure({ error: e }, "records", "load-records"), {
      initialProps: { e: teapot("req-1") as unknown },
    });
    const second = teapot("req-2");
    rerender({ e: second });
    expect(observability.reportError).toHaveBeenCalledTimes(2);
    expect(observability.reportError).toHaveBeenLastCalledWith(second, { source: "records", op: "load-records" });
    expect(result.current).toEqual({ requestId: "req-2" });
  });

  it("reports nothing for an expected failure but still returns its request id", () => {
    const { result } = renderHook(() => useReportedFailure({ error: ApiError.network("req-net", new Error("down")) }, "workouts", "load-active"));
    expect(observability.reportError).not.toHaveBeenCalled();
    expect(result.current).toEqual({ requestId: "req-net" });
  });

  it("reports nothing and returns a null request id when there is no error", () => {
    const { result } = renderHook(() => useReportedFailure({ error: null }, "progress", "load-progress-list"));
    expect(observability.reportError).not.toHaveBeenCalled();
    expect(result.current).toEqual({ requestId: null });
  });
});

describe("refactor 2 PR 3b §4.3 — useReportedFailure takes the feature's reporter", () => {
  it("with a reporter, calls it once per new error object with (op, error) and not the shared reporter", () => {
    const report = vi.fn();
    const first = teapot("req-1");
    const { rerender } = renderHook(({ e }) => useReportedFailure({ error: e }, "routines", "load-routine", report), {
      initialProps: { e: first as unknown },
    });
    rerender({ e: first });
    expect(report.mock.calls).toEqual([["load-routine", first]]);
    const second = teapot("req-2");
    rerender({ e: second });
    expect(report.mock.calls).toEqual([
      ["load-routine", first],
      ["load-routine", second],
    ]);
    expect(observability.reportError).not.toHaveBeenCalled();
  });

  it("with a reporter, still returns the failure's request id", () => {
    const { result } = renderHook(() => useReportedFailure({ error: teapot("req-9") }, "routines", "load-routine", vi.fn()));
    expect(result.current).toEqual({ requestId: "req-9" });
  });
});
