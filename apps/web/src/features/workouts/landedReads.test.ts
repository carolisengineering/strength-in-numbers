import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { WorkoutDetail } from "@sin/core";
import { memoryStorageAdapter } from "../../storage/storage";
import { observability } from "../../test/observabilityStub";
import { makeWorkoutDetail } from "../../test/workoutFixtures";
import { watchLandedReads } from "./landedReads";
import { createOutbox, outboxKey } from "./outbox/outbox";
import type { OutboxOp } from "./outbox/ops";
import { WORKOUT_KEYS } from "./queries";

/** #411: only a read of the live workout that came from the server decides which failed 404 ops go. */

const detail = makeWorkoutDetail({ exercises: [{ modality: "weight_reps", name: "Row" }] });
const rowId = detail.exercises[0]!.id;
const readWithout: WorkoutDetail = { ...detail, exercises: [] };
const failed404: OutboxOp = {
  id: "op-1",
  workoutId: detail.id,
  workoutExerciseId: rowId,
  userId: "u",
  kind: "update",
  target: { setId: "s1" },
  body: { reps: 9 },
  status: "failed",
  failure: { status: 404, type: "not-found", requestId: null },
  attempted: true,
  attempts: 1,
  nextAttemptAt: 0,
  enqueuedAt: 0,
};

let queryClient: QueryClient;
afterEach(() => queryClient.clear());

function setup(initial: OutboxOp[] = [failed404]) {
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let ops: OutboxOp[] = initial;
  const discard = vi.fn((id: string) => {
    ops = ops.filter((o) => o.id !== id);
  });
  const outbox = { getState: () => ({ ops }), discard };
  const stop = watchLandedReads(queryClient, outbox);
  const serve = (data: WorkoutDetail | null, queryKey: readonly unknown[] = WORKOUT_KEYS.active) =>
    queryClient.fetchQuery({ queryKey, queryFn: () => data, staleTime: 0 });
  return { discard, stop, serve, outbox };
}

describe("#411 — watchLandedReads", () => {
  it("a server read of the live workout that lacks the exercise discards the op", async () => {
    const { discard, serve } = setup();
    await serve(readWithout);
    expect(discard).toHaveBeenCalledTimes(1);
    expect(discard).toHaveBeenCalledWith("op-1");
  });

  it("a cache write that lacks the exercise discards nothing", () => {
    const { discard } = setup();
    queryClient.setQueryData(WORKOUT_KEYS.active, readWithout);
    expect(discard).not.toHaveBeenCalled();
  });

  it("a read of no workout, or one listing the exercise, discards nothing", async () => {
    const { discard, serve } = setup();
    await serve(null);
    await serve(detail);
    expect(discard).not.toHaveBeenCalled();
  });

  it("a read of another key discards nothing", async () => {
    const { discard, serve } = setup();
    await serve(readWithout, WORKOUT_KEYS.detail(detail.id));
    expect(discard).not.toHaveBeenCalled();
  });

  it("after the unsubscribe, a read discards nothing", async () => {
    const { discard, stop, serve } = setup();
    stop();
    await serve(readWithout);
    expect(discard).not.toHaveBeenCalled();
  });

  it("a discard that writes the cache inside the event runs once and does not loop", async () => {
    const { discard, serve } = setup();
    discard.mockImplementationOnce(() => {
      queryClient.setQueryData(WORKOUT_KEYS.active, readWithout); // as applyDiscarded does; the op is not yet gone
    });
    await serve(readWithout);
    expect(discard).toHaveBeenCalledTimes(1);
  });
});

describe("minor 1053 — a throw while letting ops go is reported, and the read stays good", () => {
  it("minor 1053: a discard that throws: the read resolves with its data and the error is reported once", async () => {
    const { discard, serve } = setup();
    const error = new Error("discard");
    discard.mockImplementationOnce(() => {
      throw error;
    });
    await expect(serve(readWithout)).resolves.toEqual(readWithout);
    expect(queryClient.getQueryState(WORKOUT_KEYS.active)?.status).toBe("success");
    expect(observability.reportError.mock.calls).toEqual([[error, { source: "workouts", op: "landed-reads" }]]);
  });

  it("minor 1134: two ops gone; the first discard throws; the second is still discarded, and one report", async () => {
    const second: OutboxOp = { ...failed404, id: "op-2", target: { setId: "s2" } };
    const { discard, serve, outbox } = setup([failed404, second]);
    const error = new Error("discard");
    discard.mockImplementationOnce(() => {
      throw error;
    });

    await serve(readWithout);

    expect(discard.mock.calls).toEqual([["op-1"], ["op-2"]]);
    expect(outbox.getState().ops.map((o) => o.id)).toEqual(["op-1"]);
    expect(observability.reportError.mock.calls).toEqual([[error, { source: "workouts", op: "landed-reads" }]]);
  });
});

describe("minor 1055 — a failed 404 op stored before a reload is let go by the first landed read", () => {
  it("minor 1055: loaded from storage, discarded by a server read without its exercise, and gone from the stored file", async () => {
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const storage = memoryStorageAdapter();
    storage.set(outboxKey("u"), JSON.stringify({ v: 1, userId: "u", ops: [failed404], idMap: {} }));
    // A REST stub that never settles, so no op leaves the queue through a send.
    const parkedRest = {
      createSet: vi.fn(() => new Promise<never>(() => {})),
      updateSet: vi.fn(() => new Promise<never>(() => {})),
      deleteSet: vi.fn(() => new Promise<never>(() => {})),
      setExerciseNote: vi.fn(() => new Promise<never>(() => {})),
    };
    const outbox = createOutbox({ storage, rest: parkedRest, userId: "u", isOnline: () => false });
    expect(outbox.getState().ops.map((o) => o.id)).toEqual(["op-1"]);

    watchLandedReads(queryClient, outbox);
    await queryClient.fetchQuery({ queryKey: WORKOUT_KEYS.active, queryFn: () => readWithout, staleTime: 0 });

    expect(outbox.getState().ops).toEqual([]);
    expect(storage.get(outboxKey("u")) ?? "").not.toContain("op-1");
  });
});
