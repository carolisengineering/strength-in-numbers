import { useRef } from "react";
import type { QueryClient } from "@tanstack/react-query";
import type { WorkoutDetail } from "@sin/core";

import { reportError } from "../../observability/reportError";
import { track } from "../../observability/track";
import type { DraftStores } from "./drafts/draftStore";
import { WORKOUT_KEYS } from "./queries";
import { rereadFresh } from "./readGuard";
import type { RestStores } from "./restStore";

/** Why the live screen leaves: the workout is gone, or the server says it is already finished. */
export type GoneReason = "gone" | "finished";

/** The workout handed back, with the active read's update counts at that moment (#447). */
interface LeftMark {
  id: string;
  dataUpdateCount: number;
  errorUpdateCount: number;
}

/**
 * The §5.8 gone path. A `404` on a set, note, section or time write also means "that row is gone" while the workout
 * is fine (an exercise removed a moment ago), so unless the caller has already re-read, `/active` is read first, and
 * the screen hands back only when the server no longer has this workout live (BL-35). Still live: stay, keep the
 * drafts and the rest timer, and say nothing; the re-read has already dropped the vanished row. A read that didn't
 * land (offline, a failed or canceled read): stay the same way, and hand the doubt to the Workouts screen, whose next
 * landed read settles it. `finished` is a server answer about the workout itself, so it leaves at once.
 *
 * Moved out of `ActiveSession` in refactor PR 12a. It holds one ref (the workout already handed back) and adds no
 * effect; like the function it replaces, it returns a new function each render, which reads that render's `workoutId`.
 * The mark keeps two failures landing together from leaving twice. It holds the active query's update counts from
 * when it was set, and it expires once the query has settled since (a read that landed or failed) with this workout
 * still shown: the hand-back didn't take (a failed read keeps the session up), so the next failure tries again (#447).
 * A cache write (`setQueryData`, a set's save, say) raises the same count, so one that still shows the workout lets a
 * later failure hand back a second time; that repeat is harmless (the same notice, drafts already cleared, one more
 * read), and telling the two apart would need a cache subscription.
 *
 * Two counts per workout: hand-backs, and doubts handed on. A call that read while this workout was handed back stays
 * quiet if its read landed or the mark still holds (minors 1066, 1069). A call whose read didn't land hands its doubt
 * on unless another call of this workout already did since it began (minors 961, 1067).
 *
 * Nobody awaits the path, so every throw in it is reported under `gone-path` (#436): a re-read that throws is one that
 * didn't land, no step before a hand-back can keep it from happening, and an `onGone` that throws leaves no mark, so
 * the next failure tries again.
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
  const leftWorkout = useRef<LeftMark | null>(null);
  // Per workout: every hand-back, so a call that read meanwhile knows one happened, and every doubt handed on.
  const handBacks = useRef(new Map<string, number>());
  const doubts = useRef(new Map<string, number>());
  const countOf = (counts: { current: Map<string, number> }): number => counts.current.get(workoutId) ?? 0;
  const bump = (counts: { current: Map<string, number> }): void => {
    counts.current.set(workoutId, countOf(counts) + 1);
  };
  // Minor 1132: a count says a call handed on; one whose `onGone` threw didn't, so it takes its count back.
  const unbump = (counts: { current: Map<string, number> }): void => {
    counts.current.set(workoutId, countOf(counts) - 1);
  };
  /** This workout's mark, unless a read has settled since it was set and still shows the workout (#447). */
  const markFor = (): LeftMark | null => {
    const mark = leftWorkout.current;
    if (mark?.id !== workoutId) return null;
    const state = queryClient.getQueryState<WorkoutDetail | null>(WORKOUT_KEYS.active);
    const settled =
      !!state && (state.dataUpdateCount > mark.dataUpdateCount || state.errorUpdateCount > mark.errorUpdateCount);
    if (settled && state.data?.id === workoutId) {
      leftWorkout.current = null;
      return null;
    }
    return mark;
  };
  const report = (error: unknown): void => reportError(error, { source: "workouts", op: "gone-path" });
  const landedReread = async (): Promise<boolean> => {
    try {
      return await rereadFresh(queryClient, WORKOUT_KEYS.active);
    } catch (error) {
      report(error);
      return false;
    }
  };
  const guarded = (step: () => void): void => {
    try {
      step();
    } catch (error) {
      report(error);
    }
  };
  const run = async (reason: GoneReason, options: { refetched?: boolean } | undefined): Promise<void> => {
    if (markFor()) return;
    const before = countOf(handBacks);
    const beforeDoubts = countOf(doubts);
    let refetched = options?.refetched ?? false;
    if (reason === "gone" && !refetched) {
      const landed = await landedReread();
      // Another call handed this workout back while this one read: it has already left, unless this read didn't land
      // and the hand-back visibly didn't take (its mark expired, minor 1066).
      if (countOf(handBacks) !== before && (landed || markFor())) return;
      if (!landed) {
        // One doubt per read: another call of this workout handed one on since this call began (minors 961, 1067).
        if (countOf(doubts) !== beforeDoubts) return;
        bump(doubts);
        guarded(() => track("workout_conflict", { kind: "unchecked" }));
        try {
          onGone({ unconfirmed: true });
        } catch (error) {
          unbump(doubts); // minor 1132: not handed on, so another call's doubt still goes
          throw error;
        }
        return;
      }
      if (queryClient.getQueryData<WorkoutDetail | null>(WORKOUT_KEYS.active)?.id === workoutId) {
        guarded(() => track("workout_conflict", { kind: "stale-target" }));
        return;
      }
      refetched = true;
    }
    const state = queryClient.getQueryState(WORKOUT_KEYS.active);
    bump(handBacks);
    const mark: LeftMark = (leftWorkout.current = {
      id: workoutId,
      dataUpdateCount: state?.dataUpdateCount ?? 0,
      errorUpdateCount: state?.errorUpdateCount ?? 0,
    });
    // Each step before the hand-back is guarded on its own, so none of them can keep the screen from leaving.
    if (drafts) guarded(() => drafts.clearWorkout(workoutId));
    if (restStores) guarded(() => restStores.clearWorkout(workoutId));
    guarded(() => track("workout_conflict", { kind: reason }));
    try {
      onGone(refetched ? { refetched: true } : options);
    } catch (error) {
      // The screen didn't hand back: the next failure must not be stopped by this mark, nor a call re-reading
      // meanwhile by its count (minor 1132).
      if (leftWorkout.current === mark) leftWorkout.current = null;
      unbump(handBacks);
      throw error;
    }
  };
  return (reason, options) => {
    run(reason, options).catch(report);
  };
}
