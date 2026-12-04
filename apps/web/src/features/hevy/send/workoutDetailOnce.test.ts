import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import type { SessionPatch, WorkoutDetail } from "@sin/core";

import { sendFixture, WORKOUT_ID } from "../../../test/hevySendFakes";
import { deferred } from "../../../test/workoutHarness";
import { WORKOUT_KEYS } from "../../workouts/queries";
import { regroupQueueFor, type QueueHooks } from "../../workouts/regroupQueue";
import { workoutDetailOnce } from "./workoutDetailOnce";

/** Lets every already-resolved promise run its continuations. */
const settle = async (): Promise<void> => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
};

function client() {
  const detail = sendFixture().detail;
  const getById = vi.fn<(id: string) => Promise<WorkoutDetail>>(async () => detail);
  return { detail, getById, workouts: { getById } };
}

describe("workoutDetailOnce (refactor PR 14c)", () => {
  it("is the workout's detail key, read fresh once, never retried, sent even offline", () => {
    const c = client();
    const opts = workoutDetailOnce(new QueryClient(), c.workouts, WORKOUT_ID);
    expect(opts.queryKey).toEqual(WORKOUT_KEYS.detail(WORKOUT_ID));
    expect(opts.staleTime).toBe(0);
    expect(opts.retry).toBe(false);
    expect(opts.networkMode).toBe("always");
  });

  it("its queryFn reads the workout by its id", async () => {
    const c = client();
    await expect(workoutDetailOnce(new QueryClient(), c.workouts, WORKOUT_ID).queryFn()).resolves.toBe(c.detail);
    expect(c.getById).toHaveBeenCalledWith(WORKOUT_ID);
  });

  it("Review Focus 5 (Spec 10.8): the read waits for the workout's running regroup to drain", async () => {
    const queryClient = new QueryClient();
    const c = client();
    const send = deferred<unknown>();
    const stop = deferred<void>();
    const hooks: QueueHooks = { send: () => send.promise, onStop: () => stop.promise };
    const patch: SessionPatch = { id: "a", position: 1 };
    void regroupQueueFor(queryClient, WORKOUT_KEYS.detail(WORKOUT_ID)).enqueue({ patches: [patch], op: { type: "move", id: "a", direction: "down" } }, hooks);

    const read = workoutDetailOnce(queryClient, c.workouts, WORKOUT_ID).queryFn();
    await settle();
    expect(c.getById).not.toHaveBeenCalled();

    send.resolve({});
    await settle();
    expect(c.getById).toHaveBeenCalledTimes(1);
    await expect(read).resolves.toBe(c.detail);
    stop.resolve();
  });
});
