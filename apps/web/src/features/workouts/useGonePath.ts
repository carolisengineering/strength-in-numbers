import { useCallback, useLayoutEffect, useRef, type RefObject } from "react";
import type { QueryClient } from "@tanstack/react-query";
import type { WorkoutDetail } from "@sin/core";

import { reportError } from "../../observability/reportError";
import { track } from "../../observability/track";
import type { DraftStores } from "./drafts/draftStore";
import { WORKOUT_KEYS } from "./queries";
import { rereadFresh } from "./readGuard";
import type { RestStores } from "./restStore";
import type { GoneReason } from "./sessionErrors";

/** The workout handed back, with the active read's update counts at that moment (#447). */
interface LeftMark {
  id: string;
  dataUpdateCount: number;
  errorUpdateCount: number;
}

/** What the screen passes in: its query client, the workout it shows, the stores to clear and the hand-back. */
export interface GoneDeps {
  queryClient: QueryClient;
  workoutId: string;
  drafts: Pick<DraftStores, "clearWorkout"> | null;
  restStores: Pick<RestStores, "clearWorkout"> | null;
  onGone: (options?: { refetched?: boolean; unconfirmed?: boolean }) => void;
}

/** One gone call, for the workout its caller's render belongs to. */
export type Gone = (workoutId: string, reason: GoneReason, options?: { refetched?: boolean }) => void;

interface GoneRefs {
  /** BL-35: the workout this screen has already handed back, so a second failure landing with the first leaves once. */
  leftWorkout: RefObject<LeftMark | null>;
  /** Per workout: every hand-back, so a call that read meanwhile knows one happened. */
  handBacks: RefObject<Map<string, number>>;
  /** Per workout: every doubt handed on. */
  doubts: RefObject<Map<string, number>>;
}

function report(error: unknown): void {
  reportError(error, { source: "workouts", op: "gone-path" });
}

function guarded(step: () => void): void {
  try {
    step();
  } catch (error) {
    report(error);
  }
}

async function landedReread(queryClient: QueryClient): Promise<boolean> {
  try {
    return await rereadFresh(queryClient, WORKOUT_KEYS.active);
  } catch (error) {
    report(error);
    return false;
  }
}

function countOf(counts: RefObject<Map<string, number>>, id: string): number {
  return counts.current.get(id) ?? 0;
}

function bump(counts: RefObject<Map<string, number>>, id: string): void {
  counts.current.set(id, countOf(counts, id) + 1);
}

// Minor 1132: a count says a call handed on; one whose `onGone` threw didn't, so it takes its count back.
function unbump(counts: RefObject<Map<string, number>>, id: string): void {
  counts.current.set(id, countOf(counts, id) - 1);
}

/** The call's workout's mark, unless a read has settled since it was set and still shows the workout (#447). */
function markFor(left: RefObject<LeftMark | null>, at: GoneDeps): LeftMark | null {
  const mark = left.current;
  if (mark?.id !== at.workoutId) return null;
  const state = at.queryClient.getQueryState<WorkoutDetail | null>(WORKOUT_KEYS.active);
  const settled =
    !!state && (state.dataUpdateCount > mark.dataUpdateCount || state.errorUpdateCount > mark.errorUpdateCount);
  if (settled && state.data?.id === at.workoutId) {
    left.current = null;
    return null;
  }
  return mark;
}

/** One call's path, reading its workout, client, stores and hand-back from `at`, the snapshot taken at its start. */
async function run(
  refs: GoneRefs,
  at: GoneDeps,
  reason: GoneReason,
  options: { refetched?: boolean } | undefined,
): Promise<void> {
  const { queryClient, workoutId, drafts, restStores, onGone } = at;
  const { leftWorkout, handBacks, doubts } = refs;
  if (markFor(leftWorkout, at)) return;
  const before = countOf(handBacks, workoutId);
  const beforeDoubts = countOf(doubts, workoutId);
  let refetched = options?.refetched ?? false;
  if (reason === "gone" && !refetched) {
    const landed = await landedReread(queryClient);
    // Another call handed this workout back while this one read: it has already left, unless this read didn't land
    // and the hand-back visibly didn't take (its mark expired, minor 1066).
    if (countOf(handBacks, workoutId) !== before && (landed || markFor(leftWorkout, at))) return;
    if (!landed) {
      // One doubt per read: another call of this workout handed one on since this call began (minors 961, 1067).
      if (countOf(doubts, workoutId) !== beforeDoubts) return;
      bump(doubts, workoutId);
      guarded(() => track("workout_conflict", { kind: "unchecked" }));
      try {
        onGone({ unconfirmed: true });
      } catch (error) {
        unbump(doubts, workoutId); // minor 1132: not handed on, so another call's doubt still goes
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
  bump(handBacks, workoutId);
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
    unbump(handBacks, workoutId);
    throw error;
  }
}

/**
 * The §5.8 gone path. A `404` on a set, note, section or time write also means "that row is gone" while the workout
 * is fine (an exercise removed a moment ago), so unless the caller has already re-read, `/active` is read first, and
 * the screen hands back only when the server no longer has this workout live (BL-35). Still live: stay, keep the
 * drafts and the rest timer, and say nothing; the re-read has already dropped the vanished row. A read that didn't
 * land (offline, a failed or canceled read): stay the same way, and hand the doubt to the Workouts screen, whose next
 * landed read settles it. `finished` is a server answer about the workout itself, so it leaves at once.
 *
 * Moved out of `ActiveSession` in refactor PR 12a. It holds four refs: the latest render's arguments (written in a
 * layout effect), the workout already handed back, and the hand-back and doubt counts per workout. It adds no passive
 * effect and returns one function for the screen's life (minors 979, 1070), so `ActiveSession`'s card value keeps its
 * identity. Every caller names the workout its render belongs to. A call for a workout the screen no longer shows
 * does nothing, so a late failure from before a swap never touches the workout shown now. Any other call reads the
 * latest arguments once, at its start, and keeps them through its re-read (minor 1069).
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
 * Call it from a handler or a passive effect, never during render or from a layout effect: the latest arguments are
 * written in this screen's own layout effect, which runs after its children's, so an earlier call would read the last
 * render's (minor 1293).
 *
 * Nobody awaits the path, so every throw in it is reported under `gone-path` (#436): a re-read that throws is one that
 * didn't land, no step before a hand-back can keep it from happening, and an `onGone` that throws leaves no mark, so
 * the next failure tries again.
 */
export function useGonePath(deps: GoneDeps): Gone {
  const latest = useRef<GoneDeps>(deps);
  // A render-time write is what react-hooks' `refs` rule forbids; as `ActiveSession`'s `currentIdRef`.
  useLayoutEffect(() => {
    latest.current = deps;
  });
  const leftWorkout = useRef<LeftMark | null>(null);
  const handBacks = useRef(new Map<string, number>());
  const doubts = useRef(new Map<string, number>());
  return useCallback<Gone>((workoutId, reason, options) => {
    const at = latest.current;
    // A call for a workout this screen no longer shows does nothing; the caller's render belonged to it (minor 979).
    if (at.workoutId !== workoutId) return;
    // One snapshot per call, kept through its re-read (minor 1069).
    run({ leftWorkout, handBacks, doubts }, at, reason, options).catch(report);
  }, []);
}
