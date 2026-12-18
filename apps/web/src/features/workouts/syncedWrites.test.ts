import { QueryClient } from "@tanstack/react-query";
import type { WorkoutDetail } from "@sin/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { observability } from "../../test/observabilityStub";
import { quiet } from "../../test/quiet";
import { readSource } from "../../test/sourceScan";
import { makeSet, makeWorkoutDetail } from "../../test/workoutFixtures";
import type { Outbox, OutboxState } from "./outbox/outbox";
import type { CreateOp, NoteOp, RoundOp } from "./outbox/ops";
import { WORKOUT_KEYS } from "./queries";
import { applyNoteSynced, applySectionSynced, applySynced, writeActiveAndReproject } from "./syncedWrites";

const EMPTY: OutboxState = { ops: [], idMap: {}, online: true, conflict: false, durable: true };

function fakeOutbox(calls: string[] = []): Outbox & { getState: ReturnType<typeof vi.fn> } {
  const getState = vi.fn(() => {
    calls.push("getState");
    return EMPTY;
  });
  return { getState } as unknown as Outbox & { getState: ReturnType<typeof vi.fn> };
}

const clients: QueryClient[] = [];
afterEach(() => {
  for (const c of clients.splice(0)) c.clear();
});

function setup(workout: WorkoutDetail | null) {
  // Not watched by quiet(): it would add its own isFetching calls to the ones a test here lists. No query here waits on a timer.
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(queryClient);
  queryClient.setQueryData(WORKOUT_KEYS.active, workout);
  const invalidate = vi.spyOn(queryClient, "invalidateQueries");
  return { queryClient, invalidate };
}

/** A read of `active` held open until the test lets it go (it never does: the helper cancels it). */
function startHeldRead(queryClient: QueryClient) {
  void queryClient.fetchQuery({ queryKey: WORKOUT_KEYS.active, queryFn: () => new Promise<WorkoutDetail | null>(() => {}) }).catch(() => {});
}

const common = (workoutId: string) => ({ id: "op1", workoutId, userId: "u", status: "queued" as const, attempted: true, attempts: 1, nextAttemptAt: 0, enqueuedAt: 0 });

describe("refactor 8a — writeActiveAndReproject, the provider's one synced-write skeleton", () => {
  it("cancels a read in flight before the write, and re-reads after it", async () => {
    const workout = makeWorkoutDetail({ exercises: [{ modality: "weight_reps" }] });
    const { queryClient, invalidate } = setup(workout);
    const calls: string[] = [];
    const cancel = vi.spyOn(queryClient, "cancelQueries");
    startHeldRead(queryClient);
    expect(queryClient.isFetching({ queryKey: WORKOUT_KEYS.active })).toBe(1);

    const write = vi.fn((d: WorkoutDetail) => {
      calls.push("write");
      return { ...d, title: "Written" };
    });
    writeActiveAndReproject(queryClient, fakeOutbox(calls), workout.id, write, false);
    expect(cancel).toHaveBeenCalledWith({ queryKey: WORKOUT_KEYS.active });
    expect(write).not.toHaveBeenCalled(); // the write waits for the cancel
    await quiet();

    expect(queryClient.getQueryData<WorkoutDetail>(WORKOUT_KEYS.active)?.title).toBe("Written");
    expect(invalidate).toHaveBeenCalledWith({ queryKey: WORKOUT_KEYS.active });
    expect(calls).toEqual(["write", "getState"]);
  });

  it("with nothing in flight and alsoReread false, writes and does not re-read", async () => {
    const workout = makeWorkoutDetail();
    const { queryClient, invalidate } = setup(workout);
    writeActiveAndReproject(queryClient, fakeOutbox(), workout.id, (d) => ({ ...d, title: "Written" }), false);
    await quiet();
    expect(queryClient.getQueryData<WorkoutDetail>(WORKOUT_KEYS.active)?.title).toBe("Written");
    expect(invalidate).not.toHaveBeenCalled();
  });

  it("with alsoReread true, re-reads even with nothing in flight", async () => {
    const workout = makeWorkoutDetail();
    const { queryClient, invalidate } = setup(workout);
    writeActiveAndReproject(queryClient, fakeOutbox(), workout.id, (d) => d, true);
    await quiet();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: WORKOUT_KEYS.active });
  });

  it("returns another workout's cached detail untouched, and an empty cache as it is", async () => {
    const other = makeWorkoutDetail();
    const { queryClient } = setup(other);
    const outbox = fakeOutbox();
    const write = vi.fn((d: WorkoutDetail) => d);
    writeActiveAndReproject(queryClient, outbox, "not-the-cached-workout", write, false);
    await quiet();
    expect(queryClient.getQueryData(WORKOUT_KEYS.active)).toBe(other);
    expect(write).not.toHaveBeenCalled();
    expect(outbox.getState).not.toHaveBeenCalled();

    queryClient.setQueryData(WORKOUT_KEYS.active, null);
    writeActiveAndReproject(queryClient, outbox, other.id, write, false);
    await quiet();
    expect(queryClient.getQueryData(WORKOUT_KEYS.active)).toBeNull();
  });

  it("reads the outbox inside the cache updater, after the cancel resolves", async () => {
    const workout = makeWorkoutDetail();
    const { queryClient } = setup(workout);
    const calls: string[] = [];
    const isFetching = queryClient.isFetching.bind(queryClient);
    vi.spyOn(queryClient, "isFetching").mockImplementation((filters) => {
      calls.push("isFetching");
      return isFetching(filters);
    });
    const cancel = queryClient.cancelQueries.bind(queryClient);
    vi.spyOn(queryClient, "cancelQueries").mockImplementation(async (filters) => {
      calls.push("cancel");
      await cancel(filters);
      calls.push("canceled");
    });
    const setData = queryClient.setQueryData.bind(queryClient);
    vi.spyOn(queryClient, "setQueryData").mockImplementation(((key: never, updater: never) => {
      calls.push("setQueryData");
      const out = setData(key, updater);
      calls.push("setQueryData done");
      return out;
    }) as never);

    writeActiveAndReproject(queryClient, fakeOutbox(calls), workout.id, (d) => d, false);
    await quiet();
    expect(calls).toEqual(["isFetching", "cancel", "canceled", "setQueryData", "getState", "setQueryData done"]);
  });
});

describe("refactor 8a Review Focus 3 — each caller's extra re-read condition", () => {
  it("a note synced with exercise null (a 404 'done') re-reads active with no read in flight", async () => {
    const workout = makeWorkoutDetail({ exercises: [{ modality: "weight_reps" }] });
    const { queryClient, invalidate } = setup(workout);
    const op: NoteOp = { ...common(workout.id), workoutExerciseId: workout.exercises[0]!.id, kind: "note", body: { notes: "x" } };
    applyNoteSynced(queryClient, fakeOutbox(), op, null);
    await quiet();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: WORKOUT_KEYS.active });
  });

  it("a note synced with the server's exercise writes its notes and does not re-read", async () => {
    const workout = makeWorkoutDetail({ exercises: [{ modality: "weight_reps" }] });
    const { queryClient, invalidate } = setup(workout);
    const exercise = { ...workout.exercises[0]!, notes: "From the server" };
    const op: NoteOp = { ...common(workout.id), workoutExerciseId: exercise.id, kind: "note", body: { notes: "From the server" } };
    applyNoteSynced(queryClient, fakeOutbox(), op, exercise);
    await quiet();
    expect(queryClient.getQueryData<WorkoutDetail>(WORKOUT_KEYS.active)?.exercises[0]?.notes).toBe("From the server");
    expect(invalidate).not.toHaveBeenCalled();
  });

  it("a section synced with gone re-reads with no read in flight; one synced with its section doesn't", async () => {
    const workout = makeWorkoutDetail({ sections: [{ name: "Finisher" }] });
    const sectionId = workout.sections[0]!.id;
    const op: RoundOp = { ...common(workout.id), sectionId, kind: "round", round: 1, body: { seconds: 60 } };

    const gone = setup(workout);
    applySectionSynced(gone.queryClient, fakeOutbox(), op, null, true);
    await quiet();
    expect(gone.invalidate).toHaveBeenCalledWith({ queryKey: WORKOUT_KEYS.active });

    const kept = setup(workout);
    applySectionSynced(kept.queryClient, fakeOutbox(), op, { ...workout.sections[0]!, name: "Renamed" }, false);
    await quiet();
    expect(kept.queryClient.getQueryData<WorkoutDetail>(WORKOUT_KEYS.active)?.sections[0]?.name).toBe("Renamed");
    expect(kept.invalidate).not.toHaveBeenCalled();
  });

  it("a set synced with nothing in flight writes the server's row and does not re-read", async () => {
    const workout = makeWorkoutDetail({ exercises: [{ modality: "weight_reps" }] });
    const { queryClient, invalidate } = setup(workout);
    const workoutExerciseId = workout.exercises[0]!.id;
    const row = makeSet({ workoutExerciseId, reps: 12 });
    const op: CreateOp = {
      ...common(workout.id),
      workoutExerciseId,
      kind: "create",
      target: { clientGeneratedId: "k1" },
      body: { clientGeneratedId: "k1", weight: 60, weightUnit: "kg", reps: 12, isComplete: true },
    };
    applySynced(queryClient, fakeOutbox(), op, row);
    await quiet();
    expect(queryClient.getQueryData<WorkoutDetail>(WORKOUT_KEYS.active)?.exercises[0]?.sets.map((s) => s.id)).toEqual([row.id]);
    expect(invalidate).not.toHaveBeenCalled();
  });
});

/**
 * Each `export` line's name when it declares one (minor 909), otherwise the whole trimmed line (minor 1284: `export {
 * x }`, `export default`, `export enum` and any other form are named, so a new one fails the check).
 */
function exportedNames(source: string): string[] {
  return [...source.matchAll(/^export\b.*$/gm)].map((m) => {
    const named = /^export (?:async )?(?:function|const|let|class|interface|type) (\w+)/.exec(m[0]);
    return named ? named[1]! : m[0].trim();
  });
}

describe("minor 909 — the provider file is a Fast Refresh boundary", () => {
  it("Review Focus 5: WorkoutClientProvider.tsx exports only the component and its props type", () => {
    const source = readSource(import.meta.url, "./WorkoutClientProvider.tsx");
    expect(exportedNames(source)).toEqual(["WorkoutClientProviderProps", "WorkoutClientProvider"]);
  });

  it("minor 1284: any other export form is named", () => {
    expect(exportedNames("export { x };\nexport default Foo;\nexport enum E {}")).toEqual(["export { x };", "export default Foo;", "export enum E {}"]);
  });
});

describe("refactor 2 F §2.3 — a synced write that throws", () => {
  it("a write that throws is reported, not an unhandled rejection", async () => {
    const workout = makeWorkoutDetail();
    const { queryClient } = setup(workout);
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      writeActiveAndReproject(
        queryClient,
        fakeOutbox(),
        workout.id,
        () => {
          throw new TypeError("boom");
        },
        false,
      );
      await quiet();
    } finally {
      process.off("unhandledRejection", unhandled);
    }
    expect(observability.reportError.mock.calls).toEqual([[expect.any(TypeError), { source: "workout-outbox", op: "apply-synced" }]]);
    expect(unhandled).not.toHaveBeenCalled();
    expect(queryClient.getQueryData<WorkoutDetail>(WORKOUT_KEYS.active)).toBe(workout);
  });
});
