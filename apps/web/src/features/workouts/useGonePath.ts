import { useRef } from "react";
import type { QueryClient } from "@tanstack/react-query";
import type { WorkoutDetail } from "@sin/core";

import { track } from "../../observability/track";
import type { DraftStores } from "./drafts/draftStore";
import { WORKOUT_KEYS } from "./queries";
import { rereadFresh } from "./readGuard";
import type { RestStores } from "./restStore";

/** Why the live screen leaves: the workout is gone, or the server says it is already finished. */
export type GoneReason = "gone" | "finished";

/**
 * The §5.8 gone path. A `404` on a set, note, section or time write also means "that row is gone" while the workout
 * is fine (an exercise removed a moment ago), so unless the caller has already re-read, `/active` is read first, and
 * the screen hands back only when the server no longer has this workout live (BL-35). Still live: stay, keep the
 * drafts and the rest timer, and say nothing; the re-read has already dropped the vanished row. A read that didn't
 * land (offline, a failed or canceled read): stay the same way, and hand the doubt to the Workouts screen, whose next
 * landed read settles it. `finished` is a server answer about the workout itself, so it leaves at once.
 *
 * Moved out of `ActiveSession` in refactor PR 12a. It holds one ref (the workout already handed back, which lasts the
 * screen's lifetime) and adds no effect; like the function it replaces, it returns a new function each render, which
 * reads that render's `workoutId`.
 */
export function useGonePath({
  queryClient,
  workoutId,
  drafts,
  restStores,
  onGone,
}: {
  queryClient: QueryClient;
  workoutId: string;
  drafts: Pick<DraftStores, "clearWorkout"> | null;
  restStores: Pick<RestStores, "clearWorkout"> | null;
  onGone: (options?: { refetched?: boolean; unconfirmed?: boolean }) => void;
}): (reason: GoneReason, options?: { refetched?: boolean }) => void {
  // BL-35: the workout this screen has already handed back, so a second failure landing with the first leaves once.
  const leftWorkout = useRef<string | null>(null);
  return (reason, options) => {
    void (async () => {
      if (leftWorkout.current === workoutId) return;
      let refetched = options?.refetched ?? false;
      if (reason === "gone" && !refetched) {
        const landed = await rereadFresh(queryClient, WORKOUT_KEYS.active);
        if (leftWorkout.current === workoutId) return; // another failure's gone left while this one read
        if (!landed) {
          track("workout_conflict", { kind: "unchecked" });
          onGone({ unconfirmed: true });
          return;
        }
        if (queryClient.getQueryData<WorkoutDetail | null>(WORKOUT_KEYS.active)?.id === workoutId) {
          track("workout_conflict", { kind: "stale-target" });
          return;
        }
        refetched = true;
      }
      if (leftWorkout.current === workoutId) return;
      leftWorkout.current = workoutId;
      drafts?.clearWorkout(workoutId);
      restStores?.clearWorkout(workoutId);
      track("workout_conflict", { kind: reason });
      onGone(refetched ? { refetched: true } : options);
    })();
  };
}
