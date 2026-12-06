import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { WorkoutDetail } from "@sin/core";
import { makeWorkoutDetail } from "../../test/workoutFixtures";
import { watchLandedReads } from "./landedReads";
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

function setup() {
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let ops: OutboxOp[] = [failed404];
  const discard = vi.fn((id: string) => {
    ops = ops.filter((o) => o.id !== id);
  });
  const outbox = { getState: () => ({ ops }), discard };
  const stop = watchLandedReads(queryClient, outbox);
  const serve = (data: WorkoutDetail | null, queryKey: readonly unknown[] = WORKOUT_KEYS.active) =>
    queryClient.fetchQuery({ queryKey, queryFn: () => data, staleTime: 0 });
  return { discard, stop, serve };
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
