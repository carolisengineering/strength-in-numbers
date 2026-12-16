import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";

import { makeWorkoutDetail } from "../../test/workoutFixtures";
import { onActiveWorkoutRead } from "./onActiveWorkoutRead";
import { WORKOUT_KEYS } from "./queries";

const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

describe("refactor 2 PR 7 — onActiveWorkoutRead", () => {
  it("hears a read of the active workout that lands from the server, with the read and its query", async () => {
    const queryClient = client();
    const listener = vi.fn();
    onActiveWorkoutRead(queryClient, listener);
    const workout = makeWorkoutDetail();
    await queryClient.fetchQuery({ queryKey: WORKOUT_KEYS.active, queryFn: () => workout });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener.mock.calls[0]![0]).toBe(workout);
    expect(listener.mock.calls[0]![1].queryKey).toEqual(WORKOUT_KEYS.active);
  });

  it("passes a null read on (no workout is active)", async () => {
    const queryClient = client();
    const listener = vi.fn();
    onActiveWorkoutRead(queryClient, listener);
    await queryClient.fetchQuery({ queryKey: WORKOUT_KEYS.active, queryFn: () => null });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener.mock.calls[0]![0]).toBeNull();
  });

  it("ignores a cache write (a success marked manual)", () => {
    const queryClient = client();
    const listener = vi.fn();
    onActiveWorkoutRead(queryClient, listener);
    queryClient.setQueryData(WORKOUT_KEYS.active, makeWorkoutDetail());
    expect(listener).not.toHaveBeenCalled();
  });

  it("ignores a failed read", async () => {
    const queryClient = client();
    const listener = vi.fn();
    onActiveWorkoutRead(queryClient, listener);
    await queryClient
      .fetchQuery({
        queryKey: WORKOUT_KEYS.active,
        queryFn: () => {
          throw new Error("offline");
        },
      })
      .catch(() => undefined);
    expect(listener).not.toHaveBeenCalled();
  });

  it("ignores another key, a key under the active one included (matched exactly)", async () => {
    const queryClient = client();
    const listener = vi.fn();
    onActiveWorkoutRead(queryClient, listener);
    await queryClient.fetchQuery({ queryKey: ["workouts", "detail", "w1"], queryFn: () => makeWorkoutDetail() });
    await queryClient.fetchQuery({ queryKey: [...WORKOUT_KEYS.active, "more"], queryFn: () => makeWorkoutDetail() });
    expect(listener).not.toHaveBeenCalled();
  });

  it("returns the unsubscribe", async () => {
    const queryClient = client();
    const listener = vi.fn();
    const stop = onActiveWorkoutRead(queryClient, listener);
    stop();
    await queryClient.fetchQuery({ queryKey: WORKOUT_KEYS.active, queryFn: () => makeWorkoutDetail() });
    expect(listener).not.toHaveBeenCalled();
  });
});
