import { act, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import type { WorkoutDetail } from "@sin/core";

import { memoryStorageAdapter } from "../../storage/storage";
import { makeSet, makeWorkoutDetail } from "../../test/workoutFixtures";
import { createOutbox, type TestableOutbox } from "./outbox/outbox";
import { OutboxContext } from "./outbox/OutboxContext";
import type { FinishOp } from "./outbox/ops";
import { WORKOUT_KEYS } from "./queries";
import { useRefusedFinish } from "./useRefusedFinish";

// #440: each refused finish starts a re-read of `/active`; only the latest refusal's re-read may flag rows. The
// re-reads are deferreds the test resolves in any order, and each one seeds the cache with what that read "returned".

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

const WORKOUT = makeWorkoutDetail({ exercises: [{ modality: "weight_reps", name: "X", sets: [makeSet({ setNumber: 1, weight: 60, reps: 8 })] }] });

/** The workout as a re-read returns it: one new incomplete working set, whose id comes back with it. */
function withIncomplete(): { workout: WorkoutDetail; setId: string } {
  const exercise = WORKOUT.exercises[0]!;
  const set = makeSet({ setNumber: 2, workoutExerciseId: exercise.id, weight: null, weightUnit: null, reps: 8, isComplete: false });
  return { workout: { ...WORKOUT, exercises: [{ ...exercise, sets: [...exercise.sets, set] }] }, setId: set.id };
}

const refused = (id: string): FinishOp => ({
  id,
  workoutId: WORKOUT.id,
  userId: "u1",
  status: "failed",
  attempted: true,
  attempts: 1,
  nextAttemptAt: 0,
  enqueuedAt: 0,
  kind: "finish",
  body: { endedAt: "2026-12-06T10:15:00.000Z" },
  meta: { startedAt: "2026-12-06T09:00:00.000Z", exerciseCount: 1, setCount: 1, endedEarly: false, unloggedPlannedSets: 0, hadPlannedDuration: false },
  failure: { status: 409, type: "incomplete-working-sets", requestId: null },
});

function setup() {
  const queryClient = new QueryClient();
  const outbox: TestableOutbox = createOutbox({ storage: memoryStorageAdapter(), rest: {} as never, userId: "u1", isOnline: () => true });
  const reads: ReturnType<typeof deferred>[] = [];
  const refetchActive = vi.fn(() => {
    const read = deferred();
    reads.push(read);
    return read.promise;
  });
  const flagAndScroll = vi.fn();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <OutboxContext.Provider value={outbox}>{children}</OutboxContext.Provider>
    </QueryClientProvider>
  );
  const hook = renderHook(
    () => useRefusedFinish({ workout: WORKOUT, failedCount: 0, flagAndScroll, refetchActive, mounted: { current: true } }),
    { wrapper },
  );
  /** Seed the cache with what this read returned, then let it land. */
  const land = async (index: number, workout: WorkoutDetail) => {
    queryClient.setQueryData(WORKOUT_KEYS.active, workout);
    await act(async () => {
      reads[index]!.resolve();
      await reads[index]!.promise;
    });
  };
  return { hook, outbox, refetchActive, flagAndScroll, land };
}

describe("#440 — an older refusal's re-read changes nothing", () => {
  it("the first refusal's re-read landing after the second's", async () => {
    const { hook, outbox, refetchActive, flagAndScroll, land } = setup();
    act(() => outbox.__setForTests([refused("finish-a")]));
    expect(refetchActive).toHaveBeenCalledTimes(1);
    act(() => outbox.__setForTests([refused("finish-b")])); // Finish again, refused again: the op is replaced
    expect(refetchActive).toHaveBeenCalledTimes(2);

    const newer = withIncomplete();
    await land(1, newer.workout);
    expect(flagAndScroll.mock.calls).toEqual([[[newer.setId]]]);
    expect(hook.result.current.rereadDone).toBe(true);

    await land(0, withIncomplete().workout); // the older read lands last

    expect(flagAndScroll.mock.calls).toEqual([[[newer.setId]]]);
    expect(hook.result.current.rereadDone).toBe(true);
  });

  it("a refusal dismissed while its re-read is in flight flags nothing", async () => {
    const { outbox, refetchActive, flagAndScroll, land } = setup();
    act(() => outbox.__setForTests([refused("finish-a")]));
    expect(refetchActive).toHaveBeenCalledTimes(1);
    act(() => outbox.__setForTests([])); // Dismiss removes the refused op

    await land(0, withIncomplete().workout);

    expect(flagAndScroll).not.toHaveBeenCalled();
  });
});
