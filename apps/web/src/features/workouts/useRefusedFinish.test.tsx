import { act, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { useLayoutEffect, useState, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import type { WorkoutDetail } from "@sin/core";

import { memoryStorageAdapter } from "../../storage/storage";
import { watchClient } from "../../test/busy";
import { quiet } from "../../test/quiet";
import { makeSet, makeWorkoutDetail } from "../../test/workoutFixtures";
import { createOutbox, type TestableOutbox } from "./outbox/outbox";
import { OutboxContext } from "./outbox/OutboxContext";
import type { FinishOp } from "./outbox/ops";
import { WORKOUT_KEYS } from "./queries";
import type { CurrentExercise } from "./useCurrentExercise";
import { useFlaggedRows } from "./useFlaggedRows";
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
  const queryClient = watchClient(new QueryClient());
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
    expect(flagAndScroll.mock.calls).toEqual([[[newer.setId], newer.workout]]);
    expect(hook.result.current.rereadDone).toBe(true);

    await land(0, withIncomplete().workout); // the older read lands last

    expect(flagAndScroll.mock.calls).toEqual([[[newer.setId], newer.workout]]);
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

const NOOP = () => {};

/**
 * Minor 1125: the screen's shape. The workout comes from the cache through `useQuery`, so the re-read's `fresh` and the
 * drawn object share identity as they do on the screen, and the real `useFlaggedRows` decides `flagsDrawn`. `drawnSeen`
 * records `flagsDrawn` on each commit that shows flags (a layout effect: a render React discards never paints).
 */
function screenSetup(initial: WorkoutDetail = WORKOUT) {
  const queryClient = watchClient(new QueryClient());
  queryClient.setQueryData(WORKOUT_KEYS.active, initial);
  const outbox: TestableOutbox = createOutbox({ storage: memoryStorageAdapter(), rest: {} as never, userId: "u1", isOnline: () => true });
  const reads: ReturnType<typeof deferred>[] = [];
  const refetchActive = vi.fn(() => {
    const read = deferred();
    reads.push(read);
    return read.promise;
  });
  const drawnSeen: boolean[] = [];
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <OutboxContext.Provider value={outbox}>{children}</OutboxContext.Provider>
    </QueryClientProvider>
  );
  const hook = renderHook(
    () => {
      const workout = useQuery({ queryKey: WORKOUT_KEYS.active, queryFn: () => new Promise<WorkoutDetail>(() => {}), enabled: false })
        .data as WorkoutDetail;
      const [currentId, setCurrentId] = useState<string | null>(workout.exercises[0]!.id);
      const current: CurrentExercise = { currentId, select: setCurrentId, selectWhenAdded: NOOP, advanceFrom: NOOP, choiceNow: () => 0 };
      const exercises = [...workout.exercises].sort((a, b) => a.position - b.position);
      const rows = useFlaggedRows({ workout, exercises, sync: new Map(), current, onShowFailed: NOOP });
      useRefusedFinish({ workout, failedCount: 0, flagAndScroll: rows.flagAndScroll, refetchActive, mounted: { current: true } });
      useLayoutEffect(() => {
        if (rows.flaggedIds.size > 0) drawnSeen.push(rows.flagsDrawn);
      });
      return rows;
    },
    { wrapper },
  );
  const resolveRead = async (index: number) => {
    await act(async () => {
      reads[index]!.resolve();
      await reads[index]!.promise;
    });
  };
  return { hook, outbox, queryClient, drawnSeen, resolveRead };
}

describe("06.7 AC29, minor 1125 — a newer workout committed before the re-read's flags", () => {
  it("minor 1125: N commits after the re-read's write and before its .then; the flags are drawn on their own render", async () => {
    const { hook, outbox, queryClient, drawnSeen, resolveRead } = screenSetup();
    act(() => outbox.__setForTests([refused("finish-a")]));
    const { workout: f } = withIncomplete();
    const exercise = f.exercises[0]!;
    const n: WorkoutDetail = {
      ...f,
      exercises: [{ ...exercise, sets: [...exercise.sets, makeSet({ setNumber: 3, workoutExerciseId: exercise.id, weight: 60, reps: 8 })] }],
    };
    queryClient.setQueryData(WORKOUT_KEYS.active, f); // the re-read's write
    queryClient.setQueryData(WORKOUT_KEYS.active, n); // a newer object that still holds the flagged set
    await quiet(); // N commits

    await resolveRead(0);

    expect(drawnSeen).toEqual([true]);
    expect(hook.result.current.flagged.size).toBe(1);
  });

  it("Review Focus 1: a re-read that changed nothing keeps the shown object and is drawn at once", async () => {
    const { workout } = withIncomplete();
    const { outbox, queryClient, drawnSeen, resolveRead } = screenSetup(workout);
    act(() => outbox.__setForTests([refused("finish-a")]));
    queryClient.setQueryData(WORKOUT_KEYS.active, structuredClone(workout)); // structural sharing keeps the shown object

    await resolveRead(0);

    expect(drawnSeen).toEqual([true]);
  });
});
