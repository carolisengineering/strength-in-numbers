import { useEffect, useLayoutEffect, useRef, type MutableRefObject } from "react";
import type { Exercise, SessionOp, SessionPatch, SessionSlot, WorkoutDetail, WorkoutExerciseDetail } from "@sin/core";

import type { Banner } from "./messages";
import type { GroupCause } from "./sections/useTimedGrouping";
import type { GroupTrigger } from "./sections/timedGrouping";
import { segmentSlots, type SectionSegment } from "./sectionSegments";
import { freshSlots, type Regroup } from "./useRegroup";
import type { StructureLock } from "./useStructureLock";

/**
 * A Move or Superset tap on a card, before it is planned against the segment the cache holds. `lowerId`: the exercise
 * the tapped toggle names below `upperId`; a tap is dropped if the cache no longer has it there.
 */
export type RegroupRequest = { type: "move"; id: string; direction: "up" | "down" } | { type: "toggleLink"; upperId: string; lowerId: string };

/** The four failures this hook reports; both screens' failure handlers take at least these. */
export type StructureFailureOp = "add-exercise" | "move-exercise" | "regroup" | "remove-exercise";

export interface StructureDeps {
  segments: readonly SectionSegment[];
  /** The screen's map of card headings: other code reads it too (the log reveal, `useRevealMoved`). */
  headingRefs: MutableRefObject<Map<string, HTMLHeadingElement>>;
  regroup: Regroup;
  /** The screen's own lock, the one its section hooks hold. */
  structureLock: StructureLock;
  /** The screen's `useKeepMoveFocus(workout.exercises)`, so its layout effect stays in the screen. */
  moveFocus: { remember: () => void; forget: () => void };
  /** The cached workout under the screen's own key (the read it gives `useTimedGrouping`). */
  readDetail: () => WorkoutDetail | null | undefined;
  offlineText: string;
  setBanner: (banner: Banner | null) => void;
  handleFailure: (op: StructureFailureOp, error: unknown, retry?: () => void, options?: { refetched?: boolean }) => Promise<void>;
  add: (exercise: Exercise) => Promise<{ id: string; sectionId: string | null }>;
  remove: (exercise: WorkoutExerciseDetail) => Promise<unknown>;
  /** After a successful add, before a timed section may take it into its superset. */
  onAdded: (added: { id: string; sectionId: string | null }, exercise: Exercise) => void;
  onRemoved: (exercise: WorkoutExerciseDetail) => void;
  couple: (sectionId: string, trigger: GroupTrigger, cause: GroupCause) => Promise<void>;
  setPending: (pending: { name: string } | null) => void;
  setPickerOpen: (open: boolean) => void;
  setRemoving: (exercise: WorkoutExerciseDetail | null) => void;
}

export interface ExerciseStructure {
  runRegroup: (request: RegroupRequest, resend?: SessionPatch) => Promise<void>;
  addExercise: (exercise: Exercise) => Promise<void>;
  removeExercise: (exercise: WorkoutExerciseDetail) => Promise<void>;
  headingRefFor: (id: string) => (node: HTMLHeadingElement | null) => void;
}

/**
 * Add, remove and regroup exercises, the same on the live and edit screens (refactor PR 8b; Spec 18.0 D3's follow-up).
 * Everything that differs between them comes in as an argument — the mutations as closures, the cache read, the
 * offline sentence, the banner, the failure handler and what happens after a success — so this names no live
 * machinery (`shared.hygiene.test.ts`). Call it where the screen's handlers are ready (after `handleFailure` and
 * `useTimedGrouping`), so the parked-failure effect keeps its place among the screen's effects.
 */
export function useExerciseStructure(deps: StructureDeps): ExerciseStructure {
  const { segments, headingRefs, regroup, structureLock, moveFocus, readDetail, offlineText, setBanner, handleFailure } = deps;

  const headingRefFor = (id: string) => (node: HTMLHeadingElement | null) => {
    if (node) headingRefs.current.set(id, node);
    else headingRefs.current.delete(id);
  };

  // Which segment a card is in and where it starts (set after commit, never during render). A tap reads the segment's
  // order and groups from the cache (`freshSlots`), which may be ahead of the screen.
  const plannerRef = useRef(new Map<string, { slots: SessionSlot[]; start: number }>());
  useLayoutEffect(() => {
    const next = new Map<string, { slots: SessionSlot[]; start: number }>();
    for (const segment of segments) {
      const slots = segmentSlots(segment);
      for (const row of segment.rows) next.set(row.exercise.id, { slots, start: segment.start });
    }
    plannerRef.current = next;
  }, [segments]);

  async function addExercise(exercise: Exercise) {
    if (structureLock.current) return;
    structureLock.current = true;
    setBanner(null);
    deps.setPickerOpen(false);
    deps.setPending({ name: exercise.name });
    try {
      const added = await deps.add(exercise);
      deps.onAdded(added, exercise);
      // Spec 10.7 AC22: placed in a timed section (10.6's C4 line), it may join that section's superset.
      if (added.sectionId !== null) await deps.couple(added.sectionId, { join: added.id }, "added");
    } catch (error) {
      await handleFailure("add-exercise", error);
    } finally {
      deps.setPending(null);
      structureLock.current = false;
    }
  }

  /**
   * Link / unlink / block move (Spec 10.1 §6.3, as amended by Spec 10.8): the list redraws at once and the change
   * joins the workout's queue; a tap is turned away only while add, remove or a section action holds the structure
   * lock. `useRegroup` already put the list back and re-read the workout on failure. A failed plain move (one position
   * PATCH) keeps 06.1's copy and Try again, which re-sends that same absolute position; any other
   * failed plan offers none (D7). A plain move that can't be re-sent because taps were queued behind it keeps the move
   * copy, with no Try again (minor 837).
   */
  async function runRegroup(request: RegroupRequest, resend?: SessionPatch) {
    // Spec 10.8: only the screen's own writes (add, remove, a section action) turn a tap away; a regroup that is
    // saving doesn't, and this never takes the lock (`run` resolves when the whole queue stops).
    if (structureLock.own) return;
    const anchor = request.type === "move" ? request.id : request.upperId;
    const context = plannerRef.current.get(anchor);
    if (!context) return;
    // The segment as the cache has it now: a tap handled before the last redraw reached the screen plans from that redraw.
    const slots = freshSlots(readDetail(), context.slots);
    const joint = request.type === "toggleLink" ? slots.findIndex((s) => s.id === request.upperId) : -1;
    // A toggle tapped before an earlier move reached the screen: the pair on the button is no longer a joint, so link nothing.
    if (request.type === "toggleLink" && slots[joint + 1]?.id !== request.lowerId) return;
    const op: SessionOp = request.type === "move" ? request : { type: "toggleLink", index: joint };
    setBanner(null);
    if (request.type === "move") moveFocus.remember();
    const outcome = resend ? await regroup.resend(resend, op) : await regroup.run(slots, op, { positionOffset: context.start });
    if (outcome.status !== "done" && outcome.status !== "failed") moveFocus.forget();
    if (outcome.status === "refused") {
      setBanner({ tone: "warning", text: outcome.message });
    } else if (outcome.status === "offline") {
      // AC6: nothing was redrawn or sent. A Try again tapped offline keeps its Try again (the same absolute position, R1).
      setBanner({ tone: "error", text: offlineText, requestId: null, ...(resend ? { retry: () => void runRegroup(request, resend) } : {}) });
    } else if (outcome.status === "failed") {
      const { retry } = outcome;
      if (retry !== null) {
        await handleFailure("move-exercise", outcome.error, () => void runRegroup(request, retry), { refetched: true });
      } else if (outcome.plainMove) {
        await handleFailure("move-exercise", outcome.error, undefined, { refetched: true });
      } else {
        await handleFailure("regroup", outcome.error, undefined, { refetched: true });
      }
    }
    // "dropped": queued behind a change that failed; that change's outcome raised the banner.
  }

  // Spec 10.8 AC11: a change this screen's earlier instance queued failed after the lifter left; say so here.
  const orphanedRegroup = regroup.orphan;
  useEffect(() => {
    if (!orphanedRegroup) return;
    const failure = regroup.claimOrphan(readDetail()?.id ?? null); // #413: only this workout's
    if (!failure) return;
    const { op, retry, error } = failure;
    if (retry !== null && op.type === "move") void handleFailure("move-exercise", error, () => void runRegroup(op, retry), { refetched: true });
    else if (failure.plainMove) void handleFailure("move-exercise", error, undefined, { refetched: true });
    else void handleFailure("regroup", error, undefined, { refetched: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- handleFailure / runRegroup are this render's; run only when a failure is parked
  }, [orphanedRegroup]);

  async function removeExercise(exercise: WorkoutExerciseDetail) {
    if (structureLock.current) return;
    structureLock.current = true;
    setBanner(null);
    deps.setRemoving(null);
    try {
      await deps.remove(exercise);
      deps.onRemoved(exercise);
    } catch (error) {
      await handleFailure("remove-exercise", error, () => void removeExercise(exercise));
    } finally {
      structureLock.current = false;
    }
  }

  return { runRegroup, addExercise, removeExercise, headingRefFor };
}
