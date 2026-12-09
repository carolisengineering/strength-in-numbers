import { createContext, useContext } from "react";
import { useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import type { WorkoutDetail } from "@sin/core";
import { readWhenRegroupIdle } from "./regroupQueue";
import type { WorkoutClient } from "./workoutClient";

/**
 * Spec 10.8 AC7: every `queryFn` for a workout key reads through this, so no read lands an older or half-saved
 * order while a move or superset change is being sent. Re-exported here because `features/hevy/` may import only
 * this module from `workouts/`.
 */
export { readWhenRegroupIdle };

export const WORKOUT_KEYS = {
  active: ["workouts", "active"] as const,
  detail: (id: string) => ["workouts", "detail", id] as const,
};

/**
 * The seam Spec 06.2 replaces: every read and write goes through whatever client is provided here.
 * `WorkoutClientProvider` supplies the REST implementation; tests inject a fake.
 */
export const WorkoutClientContext = createContext<WorkoutClient | null>(null);

export function useWorkoutClient(): WorkoutClient {
  const client = useContext(WorkoutClientContext);
  if (client === null) throw new Error("useWorkoutClient() must be used inside <WorkoutClientProvider>");
  return client;
}

/**
 * The in-progress workout, or `null` when there is none (a 404 is data, not an error).
 * Refetches on mount and on window focus (a phone coming back from another app) — overriding the
 * app-wide `refetchOnWindowFocus: false`. `retry: false`: the error notice's button is the retry.
 * It refetches on mount unless a caller passes `refetchOnMount: false` (the list pane's Workouts screen, whose layout
 * has just read it, minor 669).
 */
export function useActiveWorkout({
  enabled = true,
  refetchOnMount = "always",
}: { enabled?: boolean; refetchOnMount?: boolean | "always" } = {}): UseQueryResult<WorkoutDetail | null> {
  const client = useWorkoutClient();
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: WORKOUT_KEYS.active,
    queryFn: (context) => readWhenRegroupIdle(queryClient, WORKOUT_KEYS.active, () => client.getActive(), context),
    // Spec 17.12 AC30: the routines layout reads it only at desktop widths, so a phone sends today's requests.
    enabled,
    staleTime: 0,
    refetchOnMount,
    refetchOnWindowFocus: true,
    retry: false,
  });
}

/**
 * Spec 18.0 D5: the plain REST client, for edit mode. Edits are pessimistic and never queued, so they
 * must not go through the queued client (whose REST fall-through for a non-active workout is an accident
 * of its `cached()` check, not a rule).
 */
export const EditWorkoutClientContext = createContext<WorkoutClient | null>(null);

export function useEditWorkoutClient(): WorkoutClient {
  const client = useContext(EditWorkoutClientContext);
  if (client === null) throw new Error("useEditWorkoutClient() must be used inside <WorkoutClientProvider>");
  return client;
}

/**
 * The edit screen's workout (Spec 18.0 §6.1): the summary's key, but always re-read on mount and on
 * focus so an edit starts from the server's truth. `retry: false`: the error notice's button is the retry.
 */
export function useEditableWorkout(id: string, { enabled = true }: { enabled?: boolean } = {}): UseQueryResult<WorkoutDetail> {
  const client = useEditWorkoutClient();
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: WORKOUT_KEYS.detail(id),
    queryFn: (context) => readWhenRegroupIdle(queryClient, WORKOUT_KEYS.detail(id), () => client.getById(id), context),
    // #160: off while the screen deletes the workout, so nothing re-reads it on the way out.
    enabled,
    // Stale at once, so a focus re-reads it (the app default staleTime would skip a focus within 30 s).
    staleTime: 0,
    refetchOnMount: "always",
    refetchOnWindowFocus: true,
    retry: false,
    // Spec 18.0 AC15: an offline device fails the read at once (so "Couldn't refresh" shows) instead of pausing it.
    networkMode: "always",
  });
}

export function useWorkoutDetail(id: string): UseQueryResult<WorkoutDetail> {
  const client = useWorkoutClient();
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: WORKOUT_KEYS.detail(id),
    queryFn: (context) => readWhenRegroupIdle(queryClient, WORKOUT_KEYS.detail(id), () => client.getById(id), context),
    retry: false,
  });
}
