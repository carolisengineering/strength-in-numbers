import type { QueryClient } from "@tanstack/react-query";

import { readWhenRegroupIdle, WORKOUT_KEYS } from "../../workouts/queries";
import type { WorkoutClient } from "../../workouts/workoutClient";

/**
 * The finished workout read fresh for a send (the button's run and auto-push's check, refactor PR 14c): never from the
 * cache, never retried, and sent even offline so both fail at once instead of pausing (AC16). It waits for a running
 * regroup on that workout (Spec 10.8), as every workout-key read must.
 */
export function workoutDetailOnce(queryClient: QueryClient, workouts: Pick<WorkoutClient, "getById">, workoutId: string) {
  return {
    queryKey: WORKOUT_KEYS.detail(workoutId),
    // The context is optional: a caller may run the function by itself (minor 832 reads its signal only before a wait).
    queryFn: (context?: { readonly signal: AbortSignal }) =>
      readWhenRegroupIdle(queryClient, WORKOUT_KEYS.detail(workoutId), () => workouts.getById(workoutId), context),
    staleTime: 0,
    retry: false,
    networkMode: "always",
  } as const;
}
