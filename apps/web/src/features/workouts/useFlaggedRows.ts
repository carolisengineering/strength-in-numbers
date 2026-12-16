import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { WorkoutDetail, WorkoutExerciseDetail } from "@sin/core";

import { findIncompleteWorkingSets } from "./incomplete";
import type { RowSync } from "./outbox/project";
import type { CurrentExercise } from "./useCurrentExercise";

const EMPTY_IDS: ReadonlySet<string> = new Set();

/**
 * The live screen's flagged and failed rows (refactor PR 12c): the rows a blocked finish flags, the first failed write,
 * their refs and the two scroll effects. `flagAndScroll` is the one way to set the flags and ask for the scroll. It is
 * called right after the screen's outbox block (it reads `sync`), where those effects were declared, so the screen
 * scrolls in the same order. `onShowFailed` is read through a ref a layout effect writes, so the latest one runs.
 */
export function useFlaggedRows({
  workout,
  exercises,
  sync,
  current,
  onShowFailed,
}: {
  workout: WorkoutDetail;
  exercises: readonly WorkoutExerciseDetail[];
  sync: ReadonlyMap<string, RowSync>;
  current: CurrentExercise;
  onShowFailed: () => void;
}): {
  flaggedIds: ReadonlySet<string>;
  flagged: ReadonlySet<string>;
  flagsDrawn: boolean;
  firstFlaggedId: string | null;
  setFirstFlaggedRef: (node: HTMLButtonElement | null) => void;
  firstFailedId: string | null;
  setFailedRowRef: (node: HTMLElement | null) => void;
  firstFailed: { rowId: string; exerciseId: string } | null;
  showFailed: () => void;
  flagAndScroll: (ids: readonly string[], from: WorkoutDetail | null) => void;
} {
  const { select: selectCurrent, choiceNow } = current;
  const [flaggedIds, setFlaggedIds] = useState<ReadonlySet<string>>(EMPTY_IDS);

  // A flag lasts only while the set is still incomplete: fixing or deleting it clears the marker.
  const flagged = useMemo(() => {
    if (flaggedIds.size === 0) return EMPTY_IDS;
    return new Set(findIncompleteWorkingSets(workout).filter((id) => flaggedIds.has(id)));
  }, [flaggedIds, workout]);

  // #439: the flags have been drawn once, since the last `flagAndScroll` (each call is a new set), the screen shows the
  // workout they were read from (`from`) or a later object. A refused Finish's re-read can render one commit after its
  // flags (Spec 06.4 AC3). Until then even a set already on screen counts as undrawn, so the banner never shows a
  // partial count (minor 1079) and never says All fixed early. A screen that already shows the source drawn is drawn at
  // once, so flags for sets it shows fixed (a queued edit) say All fixed and end the scroll. Minor 1081: another workout
  // object rendered after the flags is at least as new as their source (a later cache write builds on it), so flags it
  // doesn't hold were deleted or fixed here, and are drawn; the same object is the re-read's rows a commit behind. Minor
  // 1125: `from` is read in the same tick as the ids, so a workout committed in between is the source itself. State
  // adjusted while rendering, so the banner reads it in the same render; the scroll below reads it too.
  const committed = useRef(workout);
  useLayoutEffect(() => {
    committed.current = workout;
  });
  // The workout on screen when the flags were set (minor 1081), and whether it was their source; set with the ids.
  const [flaggedOn, setFlaggedOn] = useState<{ workout: WorkoutDetail; shown: boolean } | null>(null);
  const moved = flaggedOn !== null && workout !== flaggedOn.workout;
  const shownAtFlag = flaggedOn !== null && flaggedOn.shown;
  const [drawnFor, setDrawnFor] = useState<ReadonlySet<string> | null>(null);
  if ((shownAtFlag || moved) && flaggedIds.size > 0 && drawnFor !== flaggedIds) setDrawnFor(flaggedIds);
  const flagsDrawn = flaggedIds.size > 0 && (drawnFor === flaggedIds || shownAtFlag || moved);

  // The first flagged row in display order (exercise position, then set order) gets the ref.
  const firstFlagged = useMemo(() => {
    for (const exercise of exercises) {
      const set = exercise.sets.find((s) => flagged.has(s.id));
      if (set) return { setId: set.id, exerciseId: exercise.id };
    }
    return null;
  }, [exercises, flagged]);
  const firstFlaggedId = firstFlagged?.setId ?? null;
  const firstFlaggedRef = useRef<HTMLButtonElement | null>(null);
  const setFirstFlaggedRef = useCallback((node: HTMLButtonElement | null) => {
    firstFlaggedRef.current = node;
  }, []);

  const firstFailed = useMemo(() => {
    for (const exercise of exercises) {
      if (sync.get(exercise.id)?.state === "failed") return { rowId: exercise.id, exerciseId: exercise.id }; // a failed note sits above its exercise's sets
      const set = exercise.sets.find((s) => sync.get(s.id)?.state === "failed");
      if (set) return { rowId: set.id, exerciseId: exercise.id };
    }
    return null;
  }, [exercises, sync]);
  const firstFailedId = firstFailed?.rowId ?? null;
  const failedRowRef = useRef<HTMLElement | null>(null);
  const setFailedRowRef = useCallback((node: HTMLElement | null) => {
    failedRowRef.current = node;
  }, []);

  // Bring the first offending row into view when Finish is blocked. Spec 17.1 AC17: its card may be collapsed, so make
  // that exercise current first; the row then renders and the effect runs again once its ref is set. The request waits
  // until the flags are drawn (minor 1079), so it goes to the true first row, not the first one the screen already
  // shows; a refused Finish's re-read can render one commit after its flags (Spec 06.4 AC3). Once drawn, nothing
  // flagged left ends it, so a later read that brings one back can't scroll (#437).
  // Minor 1076: the lifter's choice count when the request was made. Once the lifter chooses another exercise the
  // request ends (owner, 2026-12-07); the hook's own selects re-record the count, so they never read as a choice. A
  // select that never lands, with no choice made, leaves the request armed (design §4). The lifter opening the flagged
  // exercise itself keeps it once the flags are drawn (minor 1214).
  const scrollPending = useRef(false);
  const choiceAt = useRef(0);
  useEffect(() => {
    if (!scrollPending.current) return;
    if (choiceNow() !== choiceAt.current) {
      // Only drawn flags name the true first row: before then, the exercise they point at may change (code review).
      if (!flagsDrawn || firstFlagged === null || current.currentId !== firstFlagged.exerciseId) {
        scrollPending.current = false;
        return;
      }
      choiceAt.current = choiceNow(); // the lifter opened the flagged exercise itself: keep going (minor 1214)
    }
    if (!flagsDrawn) return;
    if (firstFlagged === null) {
      scrollPending.current = false;
      return;
    }
    if (firstFlagged.exerciseId !== current.currentId) {
      selectCurrent(firstFlagged.exerciseId);
      choiceAt.current = choiceNow(); // our own select, not the lifter's
      return;
    }
    if (firstFlaggedRef.current === null) return;
    scrollPending.current = false;
    firstFlaggedRef.current.scrollIntoView?.({ block: "center" });
  }, [flaggedIds, firstFlagged, flagsDrawn, current.currentId, selectCurrent, choiceNow]);

  /**
   * Flag these rows and ask for the scroll to the first (none: clear the flags, no scroll). `from` is the workout the
   * ids were read from (a refused Finish's re-read, or the screen's own workout at a tap): the flags count as drawn once
   * the screen shows it or a later object (minors 1079, 1125).
   */
  const flagAndScroll = useCallback((ids: readonly string[], from: WorkoutDetail | null) => {
    scrollPending.current = ids.length > 0;
    choiceAt.current = choiceNow();
    setFlaggedIds(new Set(ids));
    setFlaggedOn({ workout: committed.current, shown: committed.current === from }); // minor 1081: on screen at the flags
  }, [choiceNow]);

  // The undo offer is made after this hook is called, so `showFailed` ends the latest one through this ref. A layout
  // effect writes it, as the screen's `currentIdRef` is written, so the screen's passive effects are unchanged.
  const onShowFailedRef = useRef(onShowFailed);
  useLayoutEffect(() => {
    onShowFailedRef.current = onShowFailed;
  });

  // Spec 17.1 AC17: "Show" on a failed write in a collapsed card makes it current, then scrolls after commit. Show tries
  // once (#438): the request holds the exercise it is for, and the tick makes the effect run right after Show's commit
  // even when the current exercise didn't change. That run spends the request; it scrolls only if that exercise is
  // current, still holds the first failed row, and the row is drawn, so nothing scrolls later on its own.
  const showFailedPending = useRef<string | null>(null);
  const [showTick, setShowTick] = useState(0);
  function showFailed() {
    if (firstFailed === null) return;
    if (firstFailed.exerciseId === current.currentId) {
      failedRowRef.current?.scrollIntoView?.({ block: "center" });
      return;
    }
    showFailedPending.current = firstFailed.exerciseId;
    onShowFailedRef.current();
    selectCurrent(firstFailed.exerciseId);
    // The tick and `selectCurrent` must commit in one render. If `select` ever becomes a deferred or transition update,
    // Show must wait for `currentId` to change instead (minor 1077).
    setShowTick((n) => n + 1);
  }
  useEffect(() => {
    const target = showFailedPending.current;
    if (target === null) return;
    showFailedPending.current = null;
    if (target !== current.currentId || target !== firstFailed?.exerciseId) return;
    failedRowRef.current?.scrollIntoView?.({ block: "center" });
  }, [showTick, current.currentId, firstFailed]);

  return {
    flaggedIds,
    flagged,
    flagsDrawn,
    firstFlaggedId,
    setFirstFlaggedRef,
    firstFailedId,
    setFailedRowRef,
    firstFailed,
    showFailed,
    flagAndScroll,
  };
}
