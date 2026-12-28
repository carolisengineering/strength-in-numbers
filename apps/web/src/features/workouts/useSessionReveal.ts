import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { WorkoutDetail, WorkoutExerciseDetail } from "@sin/core";

import { revealStep, type RevealGate } from "./revealGate";
import type { SectionSegment } from "./sectionSegments";
import type { CurrentExercise } from "./useCurrentExercise";
import { useRevealMoved } from "./useRevealMoved";
import { countSets } from "./countSets";

/**
 * The live screen's reveals (refactor PR 12b): the heading refs, the pending heading reveal, the open-panel reveal and
 * the reveal gate, with their three effects. The effects keep the order they had in `ActiveSession`, with
 * `useRevealMoved`'s effect between the first and the second, so the screen scrolls in the same order. It is called
 * where those pieces were declared, before `onLogged`.
 */
export function useSessionReveal({
  workout,
  segments,
  exercises,
  current,
  readActive,
  ready = true,
}: {
  workout: WorkoutDetail;
  segments: readonly SectionSegment[];
  exercises: readonly WorkoutExerciseDetail[];
  current: CurrentExercise;
  readActive: () => WorkoutDetail | null | undefined;
  /**
   * Minor 1357 (final review): false while the screen waits for the shell's dock slot. The open's reveal waits for it,
   * because until the dock takes its height the list is taller than the one the lifter will see.
   */
  ready?: boolean;
}): {
  headingRefs: RefObject<Map<string, HTMLHeadingElement>>;
  /** Arms the pending heading reveal; the ref stays private (minor 971). */
  revealNext: (id: string, focus: boolean) => void;
  makeCurrent: (id: string, focus: boolean) => void;
  revealPanel: (gate: RevealGate) => void;
  revealMoved: (exerciseId: string, sectionId: string | null) => void;
} {
  const { select: selectCurrent } = current;
  const headingRefs = useRef(new Map<string, HTMLHeadingElement>());
  // §6.8: a tap focuses the new card's heading; any change scrolls it into view after commit.
  const reveal = useRef<{ id: string; focus: boolean } | null>(null);
  const revealNext = useCallback((id: string, focus: boolean) => {
    reveal.current = { id, focus };
  }, []);
  const makeCurrent = useCallback(
    (id: string, focus: boolean) => {
      revealNext(id, focus);
      selectCurrent(id);
    },
    [revealNext, selectCurrent],
  );
  useEffect(() => {
    const pending = reveal.current;
    if (pending === null || pending.id !== current.currentId) return;
    const node = headingRefs.current.get(pending.id);
    if (node === undefined) return;
    reveal.current = null;
    if (pending.focus) node.focus();
    node.scrollIntoView?.({ block: "nearest" });
  }, [current.currentId]);
  // Spec 10.6 §6.4: a section move remounts its card under another <section> and keeps the current exercise, so the
  // reveal above (keyed on `currentId`) never runs. Once the moved card's heading is registered, focus and show it.
  const revealMoved = useRevealMoved(workout, segments, headingRefs, readActive);
  // Spec 17.1 AC9: on a phone the current-set panel can open below the fold (the top row, a routine note and done rows
  // sit above it). Bring it into view once when the screen opens; "nearest" does nothing when it is already visible,
  // and the scroller's scroll-padding keeps it clear of the bar.
  const shownOnOpen = useRef(false);
  const panelOf = (id: string) => headingRefs.current.get(id)?.closest("article")?.querySelector("form");
  useEffect(() => {
    if (!ready || shownOnOpen.current || current.currentId === null) return;
    const panel = panelOf(current.currentId);
    if (panel) {
      shownOnOpen.current = true;
      panel.scrollIntoView?.({ block: "nearest" });
      return;
    }
    // Minor 1352: docked (Spec 17.9), the form is in the dock, not the card, so the open shows the current card itself,
    // its heading and logged rows: "nearest" leaves a card wholly in view alone, shows the rest of one partly in view, and
    // puts a card taller than the list at its top.
    const card = headingRefs.current.get(current.currentId)?.closest("article");
    if (!card) return;
    shownOnOpen.current = true;
    card.scrollIntoView?.({ block: "nearest" });
  }, [current.currentId, ready]);
  // Spec 17.4 AC14, AC15: a log asks for the panel to be shown again, once the screen holds this many sets; an Undo
  // once the row it deleted has left the list (minor 428: a count only works for a list that grows). See the effect
  // below.
  const [revealGate, setRevealGate] = useState<RevealGate | null>(null);
  // Spec 17.4 AC14, AC15: the new row is what pushes the panel down, and it renders after `onLogged` runs (the query
  // cache tells its observers a moment later), so the reveal waits until the screen holds the set count the log left;
  // after an Undo, until the undone row has left the list (minor 428).
  // Declared after the heading's reveal, so on an advance the panel goes second. Whatever has focus then goes last, so a
  // panel taller than the room left never hides it (AC13); the bar's button is skipped, because scrolling to a sticky
  // element drags the list to its place in the flow.
  // Minor 417: a gate is dropped, with no scroll, once the lifter has chosen another card since it was set (minors 710,
  // 713: a log's and an Undo's alike, and only a choice).
  const totalSets = countSets(exercises);
  const revealNow =
    revealGate === null ? "wait" : revealStep(revealGate, { totalSets, exercises, choice: current.choiceNow() });
  useEffect(() => {
    if (revealNow === "wait") return;
    setRevealGate(null);
    if (revealNow === "drop" || current.currentId === null) return;
    panelOf(current.currentId)?.scrollIntoView?.({ block: "nearest" });
    const focused = document.activeElement;
    if (focused?.closest("main") && !focused.closest("[data-action-bar]")) focused.scrollIntoView?.({ block: "nearest" });
  }, [revealNow, current.currentId]);
  return { headingRefs, revealNext, makeCurrent, revealPanel: setRevealGate, revealMoved };
}
