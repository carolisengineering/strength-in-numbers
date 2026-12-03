import { onlineManager, QueryClient, QueryObserver } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkoutDetail } from "@sin/core";

import { observability } from "../../test/observabilityStub";
import { WORKOUT_KEYS } from "./queries";
import { useGonePath } from "./useGonePath";

// Refactor PR 12a: the BL-35 gone path, moved out of the live screen. `rereadFresh` re-reads `/active` through the
// client, so the tests fake that read with a query function on a live observer, as the screen's own read is.

const W = "w1";
const live = (id: string) => ({ id }) as WorkoutDetail;

let clients: QueryClient[] = [];
afterEach(() => {
  for (const c of clients) c.clear();
  clients = [];
  onlineManager.setOnline(true);
});

function setup(read: () => Promise<WorkoutDetail | null>) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0 } } });
  clients.push(queryClient);
  const queryFn = vi.fn(read);
  const observer = new QueryObserver(queryClient, { queryKey: WORKOUT_KEYS.active, queryFn });
  observer.subscribe(() => {});
  const drafts = { clearWorkout: vi.fn() };
  const restStores = { clearWorkout: vi.fn() };
  const onGone = vi.fn();
  const { result } = renderHook(() => useGonePath({ queryClient, workoutId: W, drafts, restStores, onGone }));
  return { queryClient, queryFn, drafts, restStores, onGone, gone: result.current };
}

const conflicts = () => observability.track.mock.calls.filter(([name]) => name === "workout_conflict");

describe("useGonePath — the live screen's BL-35 gone path", () => {
  it("a re-read without this workout leaves once, refetched, clearing drafts and the rest timer", async () => {
    let answer: WorkoutDetail | null = live(W);
    const s = setup(async () => answer);
    await waitFor(() => expect(s.queryClient.getQueryData(WORKOUT_KEYS.active)).toEqual(live(W)));
    answer = null;
    s.gone("gone");
    await waitFor(() => expect(s.onGone).toHaveBeenCalledTimes(1));
    expect(s.onGone).toHaveBeenCalledWith({ refetched: true });
    expect(s.drafts.clearWorkout).toHaveBeenCalledWith(W);
    expect(s.restStores.clearWorkout).toHaveBeenCalledWith(W);
    expect(conflicts()).toEqual([["workout_conflict", { kind: "gone" }]]);
  });

  it("two failures landing together leave once", async () => {
    let answer: WorkoutDetail | null = live(W);
    const s = setup(async () => answer);
    await waitFor(() => expect(s.queryClient.getQueryData(WORKOUT_KEYS.active)).toEqual(live(W)));
    answer = null;
    s.gone("gone");
    s.gone("gone");
    await waitFor(() => expect(s.onGone).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect(s.onGone).toHaveBeenCalledTimes(1);
    expect(s.drafts.clearWorkout).toHaveBeenCalledTimes(1);
    expect(conflicts()).toHaveLength(1);
  });

  it("a re-read that doesn't land stays, and hands the doubt on as unconfirmed", async () => {
    const s = setup(async () => live(W));
    await waitFor(() => expect(s.queryClient.getQueryData(WORKOUT_KEYS.active)).toEqual(live(W)));
    onlineManager.setOnline(false);
    s.gone("gone");
    await waitFor(() => expect(s.onGone).toHaveBeenCalledWith({ unconfirmed: true }));
    expect(s.drafts.clearWorkout).not.toHaveBeenCalled();
    expect(s.restStores.clearWorkout).not.toHaveBeenCalled();
    expect(conflicts()).toEqual([["workout_conflict", { kind: "unchecked" }]]);
  });

  it("a re-read that still has this workout live stays and says nothing", async () => {
    const s = setup(async () => live(W));
    await waitFor(() => expect(s.queryClient.getQueryData(WORKOUT_KEYS.active)).toEqual(live(W)));
    const reads = s.queryFn.mock.calls.length;
    s.gone("gone");
    await waitFor(() => expect(conflicts()).toEqual([["workout_conflict", { kind: "stale-target" }]]));
    expect(s.queryFn.mock.calls.length).toBeGreaterThan(reads);
    expect(s.onGone).not.toHaveBeenCalled();
    expect(s.drafts.clearWorkout).not.toHaveBeenCalled();
  });

  it("finished leaves at once, with no re-read", async () => {
    const s = setup(async () => live(W));
    await waitFor(() => expect(s.queryClient.getQueryData(WORKOUT_KEYS.active)).toEqual(live(W)));
    const reads = s.queryFn.mock.calls.length;
    s.gone("finished");
    await waitFor(() => expect(s.onGone).toHaveBeenCalledTimes(1));
    expect(s.onGone).toHaveBeenCalledWith(undefined);
    expect(s.queryFn.mock.calls.length).toBe(reads);
    expect(s.drafts.clearWorkout).toHaveBeenCalledWith(W);
    expect(s.restStores.clearWorkout).toHaveBeenCalledWith(W);
    expect(conflicts()).toEqual([["workout_conflict", { kind: "finished" }]]);
  });
});
