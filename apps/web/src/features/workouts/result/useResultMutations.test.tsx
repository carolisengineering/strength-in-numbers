import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import { ApiError } from "../../../api";
import { observability } from "../../../test/observabilityStub";
import { makeTimedSection } from "../../../test/workoutFixtures";
import { WorkoutClientContext } from "../queries";
import type { WorkoutClient } from "../workoutClient";
import { useResultMutations } from "./useResultMutations";
import { blankProblem } from "../../../test/problems";

/** The live writer over a client whose `putResult` fails with `error`. */
function writerFailingWith(error: unknown) {
  const client = { putResult: vi.fn().mockRejectedValue(error) } as unknown as WorkoutClient;
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={new QueryClient()}>
      <WorkoutClientContext.Provider value={client}>{children}</WorkoutClientContext.Provider>
    </QueryClientProvider>
  );
  return renderHook(() => useResultMutations(), { wrapper }).result.current;
}

const write = { kind: "result", body: { rounds: 5, reps: 9 } } as const;

describe("refactor 2 PR 3b §4.3 — a failed live Log result is reported when nobody predicted it, as its edit twin is", () => {
  it("a plain Error is reported under workouts / log-result, and the save still answers the same failure", async () => {
    const error = new Error("boom");
    const outcome = await writerFailingWith(error).save(makeTimedSection(), [write]);
    expect(outcome).toEqual({ ok: false, failedAt: 0, error });
    expect(observability.reportError).toHaveBeenCalledTimes(1);
    expect(observability.reportError).toHaveBeenCalledWith(error, { source: "workouts", op: "log-result" });
  });

  it.each([
    ["a 429", blankProblem(429, { requestId: "req-1" })],
    ["a network failure", ApiError.network("req-1", new TypeError("fetch failed"))],
  ])("%s is expected and not reported", async (_name, error) => {
    const outcome = await writerFailingWith(error).save(makeTimedSection(), [write]);
    expect(outcome).toEqual({ ok: false, failedAt: 0, error });
    expect(observability.reportError).not.toHaveBeenCalled();
  });
});
