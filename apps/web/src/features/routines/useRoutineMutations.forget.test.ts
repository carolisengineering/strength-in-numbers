import { QueryClient, QueryObserver } from "@tanstack/react-query";
import type { Routine } from "@sin/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { makeRoutine, routineId } from "../../test/workoutFixtures";
import { ROUTINE_KEYS } from "./queries";
import { forgetRoutine, forgetRoutineAndRefetch } from "./useRoutineMutations";

const GONE = makeRoutine({ id: routineId(1), name: "Push A" });
const KEPT = makeRoutine({ id: routineId(2), name: "Pull A" });

let unsubscribe: (() => void) | null = null;
afterEach(() => {
  unsubscribe?.();
  unsubscribe = null;
});

/** A client holding both routines in the list and GONE's detail; `observe` mounts the list query as a screen would. */
function seeded({ observe }: { observe: boolean }) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const listFn = vi.fn(async (): Promise<Routine[]> => [KEPT]);
  queryClient.setQueryData<Routine[]>(ROUTINE_KEYS.list, [GONE, KEPT]);
  queryClient.setQueryData<Routine>(ROUTINE_KEYS.detail(GONE.id), GONE);
  if (observe) {
    const observer = new QueryObserver(queryClient, { queryKey: ROUTINE_KEYS.list, queryFn: listFn, staleTime: Infinity });
    unsubscribe = observer.subscribe(() => {});
  }
  return { queryClient, listFn };
}

describe("Review Focus 5: the routine cache cleanups (refactor PR 15)", () => {
  it("forgetRoutine removes the detail and filters the list, with no request", async () => {
    const { queryClient, listFn } = seeded({ observe: true });

    forgetRoutine(queryClient, GONE.id);
    await Promise.resolve();

    expect(queryClient.getQueryState(ROUTINE_KEYS.detail(GONE.id))).toBeUndefined();
    expect(queryClient.getQueryData<Routine[]>(ROUTINE_KEYS.list)?.map((r) => r.id)).toEqual([KEPT.id]);
    expect(listFn).not.toHaveBeenCalled();
  });

  it("forgetRoutine leaves a list that was never read unread", () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData<Routine>(ROUTINE_KEYS.detail(GONE.id), GONE);

    forgetRoutine(queryClient, GONE.id);

    expect(queryClient.getQueryState(ROUTINE_KEYS.detail(GONE.id))).toBeUndefined();
    expect(queryClient.getQueryData(ROUTINE_KEYS.list)).toBeUndefined();
  });

  it("forgetRoutineAndRefetch removes the detail and refetches a mounted list once", async () => {
    const { queryClient, listFn } = seeded({ observe: true });

    forgetRoutineAndRefetch(queryClient, GONE.id);

    expect(queryClient.getQueryState(ROUTINE_KEYS.detail(GONE.id))).toBeUndefined();
    await vi.waitFor(() => expect(queryClient.getQueryData<Routine[]>(ROUTINE_KEYS.list)?.map((r) => r.id)).toEqual([KEPT.id]));
    expect(listFn).toHaveBeenCalledTimes(1);
  });

  it("forgetRoutineAndRefetch makes no request while no screen shows the list", async () => {
    const { queryClient, listFn } = seeded({ observe: false });

    forgetRoutineAndRefetch(queryClient, GONE.id);
    await Promise.resolve();

    expect(queryClient.getQueryState(ROUTINE_KEYS.detail(GONE.id))).toBeUndefined();
    expect(queryClient.getQueryState(ROUTINE_KEYS.list)?.isInvalidated).toBe(true);
    expect(listFn).not.toHaveBeenCalled();
  });
});
