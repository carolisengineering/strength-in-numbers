import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate } from "react-router";
import { canLinkRule, ROUTINE_SECTIONS_MAX, type Exercise, type SessionOp, type SessionPatch, type SessionSlot, type WorkoutDetail, type WorkoutExerciseDetail } from "@sin/core";

import { useSession } from "../../auth/useSession";
import { track } from "../../observability/track";
import { readKeepAwake } from "../../ui/keepAwake";
import { Button } from "../../ui/Button";
import { ConfirmDialog } from "../../ui/ConfirmDialog";
import { InlineNotice } from "../../ui/InlineNotice";
import { ActionBar } from "../../ui/ActionBar";
import { Screen } from "../../ui/Screen";
import { VisuallyHidden } from "../../ui/VisuallyHidden";
import { ExercisePicker } from "../catalog/ExercisePicker";
import { SupersetBracket } from "../routines/SupersetBracket";
import { useCatalog } from "../catalog/useCatalog";
import { advanceAfterLog } from "./currentExercise";
import { useDraftStores } from "./drafts/DraftStoreContext";
import { RestLine } from "./RestLine";
import { restAfterLog } from "./restTimer";
import { useRestStore, useRestStores } from "./useRestTimer";
import type { LoggedEvent } from "./EntryRow";
import { CollapsedExercise, ExerciseCard, moveReasonsAt, type CardLink } from "./ExerciseCard";
import { EDIT_COPY } from "./edit/editCopy";
import { ChangeTimeSheet } from "./changeTime/ChangeTimeSheet";
import { useChangeTime } from "./changeTime/useChangeTime";
import { formatStartedAt } from "./format";
import { LogActionContext, createLogActionStore } from "./logAction";
import { EndEarlyDialog } from "./EndEarlyDialog";
import { LogBarButton, type BarAction } from "./LogBarButton";
import { findIncompleteWorkingSets } from "./incomplete";
import { isNetworkFailure } from "./outbox/classify";
import { useOutbox, useOutboxState } from "./outbox/OutboxContext";
import { failedRowCount, sectionOpsState, unsavedNotes, unsavedSets, unsavedTimerEntries } from "./outbox/ops";
import { FINISH_OFFLINE_NOTE, REFUSED_LEAD, finishLocked, finishUnsentNote } from "./outbox/finishMessages";
import { refusedDetailFor, type RefusedKind } from "./refusedDetail";
import { summaryEntryState } from "./summaryEntry";
import { useWaitingFinish } from "./useWaitingFinish";
import { RESULT_COPY } from "./result/resultCopy";
import { ResultSheet } from "./result/ResultSheet";
import { useResultActions } from "./result/useResultActions";
import { useResultMutations } from "./result/useResultMutations";
import { project } from "./outbox/project";
import { SyncStatus } from "./outbox/SyncStatus";
import { WORKOUT_KEYS, useWorkoutClient } from "./queries";
import { reportUnexpected } from "./reportUnexpected";
import { resolveFailure, type Operation } from "./sessionErrors";
import { RoutineNotePanel } from "./RoutineNotePanel";
import { NewExercisesLine } from "./sections/NewExercisesLine";
import { SECTION_COPY } from "./sections/sectionCopy";
import { SectionDialogs } from "./sections/SectionDialogs";
import { useSectionActions } from "./sections/useSectionActions";
import { useSectionMutations } from "./sections/useSectionMutations";
import { sectionSegments, type SectionSegment } from "./sectionSegments";
import { SessionClock } from "./SessionClock";
import { SessionSection, segmentCapLine } from "./SessionSectionHeading";
import { collapsedSummary } from "./summaryLine";
import { supersetRows, type SupersetRow } from "./supersetRows";
import { finishStatsFor, formatMinutes } from "./finishStats";
import { FinishDialogBody, type FinishOneOff } from "./FinishDialog";
import { finishEndedAt } from "./timestamps";
import { beginFinishTap, currentFinishTap, endFinishTap } from "./finishTap";
import { useCurrentExercise } from "./useCurrentExercise";
import { freshSlots, useRegroup } from "./useRegroup";
import { useKeepMoveFocus, useStructureLock } from "./useStructureLock";
import { rereadFresh } from "./readGuard";
import { RetryingLine } from "./RetryingLine";
import { useTimedGrouping } from "./sections/useTimedGrouping";
import { useKeepScreenAwake } from "./useKeepScreenAwake";
import { confirmationLine, notSavedYet, statusLineText, undoName } from "./undoOffer";
import { useUndoLastLog } from "./useUndoLastLog";
import { revealStep, type RevealGate } from "./revealGate";
import { useToday } from "./useToday";
import { WorkoutMenu } from "./WorkoutMenu";
import { barMode, unloggedPlanned } from "./unloggedPlanned";
import { firstScrollOf } from "./refusalScroll";
import {
  useAddExercise,
  useDeleteWorkout,
  useFinishWorkout,
  useIsSetWritePending,
  useRemoveExercise,
} from "./useWorkoutMutations";
import styles from "./ActiveSession.module.css";
import { useRevealMoved } from "./useRevealMoved";

export interface ActiveSessionProps {
  workout: WorkoutDetail;
  /** A one-line message carried over from another screen (e.g. "…resumed it."). */
  notice?: string | null;
  /** Given when `notice` may be put away; omitted for a notice that tracks live state. */
  onDismissNotice?: () => void;
  /**
   * The workout is gone or finished elsewhere: hand back to the Workouts screen (§5.8 gone path).
   * `refetched` says `/active` was already re-read, so the caller need not read it again. `unconfirmed` (BL-35): the
   * check couldn't be made, so nothing was cleared; the caller settles it on the next read that lands.
   */
  onGone: (options?: { refetched?: boolean; unconfirmed?: boolean }) => void;
}

interface Banner {
  tone: "info" | "warning" | "error";
  text: string;
  requestId?: string | null;
  retry?: () => void;
}

/** A structure write, finish or discard that failed at the network (Spec 06.2 AC15). */
const OFFLINE_MESSAGE = "You're offline — try again when you have signal";
const SECTION_LIMIT_ID = "session-section-limit";
const EMPTY_IDS: ReadonlySet<string> = new Set();
/** Spec 10.7 AC39: a timed section's heading tag. */
const SYNC_TAG = { pending: RESULT_COPY.notSaved, failed: RESULT_COPY.notSavedFailed } as const;

/** `lowerId`: the exercise the tapped toggle names below `upperId`; a tap is dropped if the cache no longer has it there. */
type RegroupRequest = { type: "move"; id: string; direction: "up" | "down" } | { type: "toggleLink"; upperId: string; lowerId: string };

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * The in-progress workout (Spec 06.1 §5.3): one current exercise card (Spec 17.1), the others collapsed, a sticky action bar, the exercise picker,
 * Finish and Discard. Exercise-structure writes (add / move / regroup / remove, Spec 10.1) are serialised: each changes
 * sibling `position`s, and the next move's arithmetic comes from the list on screen, so one write plus
 * its refetch at a time (§6.3).
 */
export function ActiveSession({ workout, notice, onDismissNotice, onGone }: ActiveSessionProps) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const client = useWorkoutClient();
  const { user } = useSession();
  const catalog = useCatalog();
  const add = useAddExercise();
  const regroup = useRegroup();
  const remove = useRemoveExercise();
  const finish = useFinishWorkout();
  const discard = useDeleteWorkout();
  const retime = useChangeTime({ where: "live", client, cacheKey: WORKOUT_KEYS.active });
  const [changeTimeOpen, setChangeTimeOpen] = useState(false);
  const [changeTimeKey, setChangeTimeKey] = useState(0);
  const setWritePending = useIsSetWritePending();
  const drafts = useDraftStores();
  const restStores = useRestStores();
  const rest = useRestStore(workout.id);
  // #108: the screen stays on while a workout is open, unless this device turned it off in Profile.
  const [keepAwake] = useState(() => readKeepAwake());
  useKeepScreenAwake(keepAwake);
  const today = useToday();

  // Spec 06.5 AC10: an entry whose exercise is no longer in the workout is dropped on the next write.
  const exerciseIds = workout.exercises.map((e) => e.id).join(",");
  useEffect(() => {
    drafts?.forWorkout(workout.id).retainOnly(new Set(exerciseIds === "" ? [] : exerciseIds.split(",")));
  }, [drafts, workout.id, exerciseIds]);

  const [pickerOpen, setPickerOpen] = useState(false);
  const [pending, setPending] = useState<{ name: string } | null>(null);
  const [removing, setRemoving] = useState<WorkoutExerciseDetail | null>(null);
  const [finishOpen, setFinishOpen] = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false);
  const [endEarlyOpen, setEndEarlyOpen] = useState(false);
  // Spec 10.5 AC12 / D7: one choice for both dialogs, unchecked on every open, never persisted.
  const [keepOneOff, setKeepOneOffState] = useState(false);
  // `confirmFinish` reads the choice through this ref: a banner's Try again is a closure from an earlier
  // render, and must send the choice as it stands now (a reopened dialog has reset it).
  const keepOneOffRef = useRef(false);
  const setKeepOneOff = (keep: boolean) => {
    keepOneOffRef.current = keep;
    setKeepOneOffState(keep);
  };
  const openFinish = () => {
    setKeepOneOff(false);
    setFinishOpen(true);
  };
  const openEndEarly = () => {
    setKeepOneOff(false);
    setEndEarlyOpen(true);
  };
  const [flaggedIds, setFlaggedIds] = useState<ReadonlySet<string>>(EMPTY_IDS);
  // Minor 638: the refused op whose re-read set `flaggedIds`; until it matches, the banner says the lead alone.
  const [rereadFor, setRereadFor] = useState<string | null>(null);
  const [banner, setBanner] = useState<Banner | null>(null);
  // Synchronous guards: React state would not have updated before a second tap lands.
  const structureLock = useStructureLock(regroup.isSaving);
  const finishLock = useRef(false);
  const discardLock = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      // Spec 06.7: a tap that navigated keeps the guard until this screen is gone (code review: clearing it right after
      // navigate() could let the Workouts screen draw the waiting card for a frame before the route commits).
      if (currentFinishTap() === workout.id) endFinishTap();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the mount's workout
  }, []);

  const exercises = useMemo(
    () => [...workout.exercises].sort((a, b) => a.position - b.position),
    [workout.exercises],
  );
  const rows = useMemo(() => supersetRows(workout.exercises), [workout.exercises]);
  const segments = useMemo(() => sectionSegments(rows, workout.sections), [rows, workout.sections]);
  // Spec 17.1 §6.2: one exercise is current; the hook holds only the lifter's choice.
  const current = useCurrentExercise(rows);
  const { select: selectCurrent } = current;
  const unitPreference = user?.unitPreference ?? "kg";
  const headingRefs = useRef(new Map<string, HTMLHeadingElement>());
  // §6.8: a tap focuses the new card's heading; any change scrolls it into view after commit.
  const reveal = useRef<{ id: string; focus: boolean } | null>(null);
  const makeCurrent = useCallback(
    (id: string, focus: boolean) => {
      reveal.current = { id, focus };
      selectCurrent(id);
    },
    [selectCurrent],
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
  const revealMoved = useRevealMoved(workout, segments, headingRefs, () => queryClient.getQueryData<WorkoutDetail | null>(WORKOUT_KEYS.active));
  // Spec 17.1 AC9: on a phone the current-set panel can open below the fold (the top row, a routine note and done rows
  // sit above it). Bring it into view once when the screen opens; "nearest" does nothing when it is already visible,
  // and the scroller's scroll-padding keeps it clear of the bar.
  const shownOnOpen = useRef(false);
  const panelOf = (id: string) => headingRefs.current.get(id)?.closest("article")?.querySelector("form");
  useEffect(() => {
    if (shownOnOpen.current || current.currentId === null) return;
    const panel = panelOf(current.currentId);
    if (!panel) return;
    shownOnOpen.current = true;
    panel.scrollIntoView?.({ block: "nearest" });
  }, [current.currentId]);
  // Spec 17.4 AC14, AC15: a log asks for the panel to be shown again, once the screen holds this many sets; an Undo
  // once the row it deleted has left the list (minor 428: a count only works for a list that grows). See the effect
  // below `totalSets`.
  const [revealGate, setRevealGate] = useState<RevealGate | null>(null);

  const [logStore] = useState(createLogActionStore);
  const [announcement, setAnnouncement] = useState("");
  const currentIdRef = useRef<string | null>(current.currentId);
  useLayoutEffect(() => {
    currentIdRef.current = current.currentId;
  });

  /**
   * Spec 17.1 AC14–AC15 and AC41–AC42: after a log, read the cache the log just wrote (this render's `rows` may not
   * hold the new set yet). The rest is decided first and always (a typed-since-tap log still rests); then current moves
   * per `advanceAfterLog`, never when the lifter typed since the tap and never when they already moved elsewhere.
   */
  function onLogged(event: LoggedEvent) {
    const { exerciseId, set, advance, wasExtra } = event;
    const fresh = queryClient.getQueryData<WorkoutDetail | null>(WORKOUT_KEYS.active);
    if (!fresh || fresh.id !== workout.id) return;
    const freshRows = supersetRows(fresh.exercises);
    const restFor = restAfterLog({ rows: freshRows, loggedId: exerciseId, setType: set.setType });
    if (restFor) rest?.start(restFor.durationS);
    else rest?.clear();
    // Spec 17.5 AC1: every log offers, even one that lands after the lifter moved on.
    const logged = fresh.exercises.find((e) => e.id === exerciseId);
    if (logged) undo.offerFrom(event, { name: logged.exerciseNameSnapshot, modality: logged.modalitySnapshot }, restFor ? (rest?.get()?.startedAt ?? null) : null);
    if (!advance || currentIdRef.current !== exerciseId) return;
    const next = advanceAfterLog({ rows: freshRows, loggedId: exerciseId, wasExtra });
    // Minor 417: a tap on another card before the row lands drops the gate. Minor 710: only a tap does (the lifter's
    // choice count), so an advance that can't happen yet (an added exercise still loading) still reveals.
    setRevealGate({ kind: "count", sets: fresh.exercises.reduce((n, e) => n + e.sets.length, 0), choice: current.choiceNow() });
    if (next === exerciseId) return;
    // Logged by Enter: focus sat in the panel that unmounts now, so hand it to the new card's heading. Logged from the
    // bar: the bar's button keeps it (AC29).
    const focusInPanel = headingRefs.current.get(exerciseId)?.closest("article")?.contains(document.activeElement) ?? false;
    reveal.current = { id: next, focus: focusInPanel };
    current.advanceFrom(exerciseId, next);
    // The panel that announced "Set N logged" unmounts with the advance, so the screen says it.
    const nextName = freshRows.find((r) => r.exercise.id === next)?.exercise.exerciseNameSnapshot ?? "";
    setAnnouncement(`Set ${set.setNumber} logged. Next: ${nextName}`);
  }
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
      const slots = segment.rows.map((r) => ({ id: r.exercise.id, group: r.exercise.supersetGroup }));
      for (const row of segment.rows) next.set(row.exercise.id, { slots, start: segment.start });
    }
    plannerRef.current = next;
  }, [segments]);
  const totalSets = exercises.reduce((n, e) => n + e.sets.length, 0);
  // Spec 17.4 AC14, AC15: the new row is what pushes the panel down, and it renders after `onLogged` runs (the query
  // cache tells its observers a moment later), so the reveal waits until the screen holds the set count the log left;
  // after an Undo, until the undone row has left the list (minor 428).
  // Declared after the heading's reveal, so on an advance the panel goes second. Whatever has focus then goes last, so a
  // panel taller than the room left never hides it (AC13); the bar's button is skipped, because scrolling to a sticky
  // element drags the list to its place in the flow.
  // Minor 417: a gate is dropped, with no scroll, once the lifter has chosen another card since it was set (minors 710,
  // 713: a log's and an Undo's alike, and only a choice).
  const revealNow = revealGate === null ? "wait" : revealStep(revealGate, { totalSets, exercises, choice: current.choiceNow() });
  useEffect(() => {
    if (revealNow === "wait") return;
    setRevealGate(null);
    if (revealNow === "drop" || current.currentId === null) return;
    panelOf(current.currentId)?.scrollIntoView?.({ block: "nearest" });
    const focused = document.activeElement;
    if (focused?.closest("main") && !focused.closest("[data-action-bar]")) focused.scrollIntoView?.({ block: "nearest" });
  }, [revealNow, current.currentId]);
  // Spec 17.2 AC6: the dialogs read "now" once, when one opens, so the duration does not tick under the lifter's eyes.
  const dialogOpen = finishOpen || endEarlyOpen;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- recomputed only when a dialog opens or closes, by design
  const openedAt = useMemo(() => new Date(), [dialogOpen]);
  // Dialogs show three stats (no volume, AC9); the projected list counts a queued set (06.2).
  const dialogStats = useMemo(
    () => ({
      ...finishStatsFor({ startedAt: workout.startedAt, exercises }, finishEndedAt(workout.startedAt, workout.plannedDurationSeconds, openedAt)),
      volumeKg: null,
    }),
    [workout.startedAt, workout.plannedDurationSeconds, exercises, openedAt],
  );
  // Spec 18.0 AC38: with a plan, both dialogs say where the workout ends.
  const endsAt = workout.plannedDurationSeconds === null ? undefined : finishEndedAt(workout.startedAt, workout.plannedDurationSeconds, openedAt);
  const sectionMutations = useSectionMutations(workout.id);
  // Spec 10.8 AC8: everything but Move and Superset waits for the screen's own structure writes and for a regroup that is saving.
  const ownBusy = add.isPending || remove.isPending || pending !== null || retime.isPending || sectionMutations.pending;
  const structureBusy = ownBusy || regroup.saving;
  const moveFocus = useKeepMoveFocus(workout.exercises);

  // A flag lasts only while the set is still incomplete: fixing or deleting it clears the marker.
  const flagged = useMemo(() => {
    if (flaggedIds.size === 0) return EMPTY_IDS;
    return new Set(findIncompleteWorkingSets(workout).filter((id) => flaggedIds.has(id)));
  }, [flaggedIds, workout]);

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

  // ---- outbox (Spec 06.2) ------------------------------------------------------------------------
  const outbox = useOutbox();
  const outboxState = useOutboxState();
  // The cached workout is already projected; projecting it again only yields the per-row sync map.
  const { sync } = useMemo(() => project(workout, outboxState), [workout, outboxState]);
  // Counted in sets, not queued writes: a set with an appended edit is still one set.
  const { pending: pendingCount, failed: failedCount } = unsavedSets(outboxState.ops, workout.id, outboxState.idMap);
  const { pending: notePending, failed: noteFailed } = unsavedNotes(outboxState.ops, workout.id);
  const unsavedNoteCount = notePending + noteFailed;
  // Spec 10.7 AC39: a timed section's round / result entries, counted apart from sets and notes.
  const { pending: timerPending, failed: timerFailed } = unsavedTimerEntries(outboxState.ops, workout.id);
  const timerUnsaved = timerPending + timerFailed;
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
  // that exercise current first; the row then renders and the effect runs again once its ref is set.
  const scrollPending = useRef(false);
  useEffect(() => {
    if (!scrollPending.current || firstFlagged === null) return;
    if (firstFlagged.exerciseId !== current.currentId) {
      selectCurrent(firstFlagged.exerciseId);
      return;
    }
    if (firstFlaggedRef.current === null) return;
    scrollPending.current = false;
    firstFlaggedRef.current.scrollIntoView?.({ block: "center" });
  }, [flaggedIds, firstFlagged, current.currentId, selectCurrent]);

  // Spec 17.1 AC17: "Show" on a failed write in a collapsed card makes it current, then scrolls after commit.
  const showFailedPending = useRef(false);
  function showFailed() {
    if (firstFailed === null) return;
    if (firstFailed.exerciseId === current.currentId) {
      failedRowRef.current?.scrollIntoView?.({ block: "center" });
      return;
    }
    showFailedPending.current = true;
    undo.end();
    selectCurrent(firstFailed.exerciseId);
  }
  useEffect(() => {
    if (!showFailedPending.current || failedRowRef.current === null) return;
    showFailedPending.current = false;
    failedRowRef.current.scrollIntoView?.({ block: "center" });
  }, [current.currentId]);

  const refetchActive = () => queryClient.invalidateQueries({ queryKey: WORKOUT_KEYS.active });

  // BL-35: the workout this screen has already handed back, so a second failure landing with the first leaves once.
  const leftWorkout = useRef<string | null>(null);
  /**
   * The §5.8 gone path. A `404` on a set, note, section or time write also means "that row is gone" while the workout
   * is fine (an exercise removed a moment ago), so unless the caller has already re-read, `/active` is read first, and
   * the screen hands back only when the server no longer has this workout live (BL-35). Still live: stay, keep the
   * drafts and the rest timer, and say nothing; the re-read has already dropped the vanished row. A read that didn't
   * land (offline, a failed or canceled read): stay the same way, and hand the doubt to the Workouts screen, whose next
   * landed read settles it. `finished` is a server answer about the workout itself, so it leaves at once.
   */
  const gone = (reason: "gone" | "finished", options?: { refetched?: boolean }): void => {
    void (async () => {
      if (leftWorkout.current === workout.id) return;
      let refetched = options?.refetched ?? false;
      if (reason === "gone" && !refetched) {
        const landed = await rereadFresh(queryClient, WORKOUT_KEYS.active);
        if (leftWorkout.current === workout.id) return; // another failure's gone left while this one read
        if (!landed) {
          track("workout_conflict", { kind: "unchecked" });
          onGone({ unconfirmed: true });
          return;
        }
        if (queryClient.getQueryData<WorkoutDetail | null>(WORKOUT_KEYS.active)?.id === workout.id) {
          track("workout_conflict", { kind: "stale-target" });
          return;
        }
        refetched = true;
      }
      if (leftWorkout.current === workout.id) return;
      leftWorkout.current = workout.id;
      drafts?.clearWorkout(workout.id);
      restStores?.clearWorkout(workout.id);
      track("workout_conflict", { kind: reason });
      onGone(refetched ? { refetched: true } : options);
    })();
  };

  // Spec 10.7 AC22: a timed section's grouping, through this screen's regroup, banner and lock.
  const timedGrouping = useTimedGrouping({
    regroup,
    reread: () => rereadFresh(queryClient, WORKOUT_KEYS.active),
    readDetail: () => queryClient.getQueryData<WorkoutDetail | null>(WORKOUT_KEYS.active),
    setBanner,
    structureLock,
  });

  // Spec 10.6: the section controls take this screen's lock, banner, status line and gone path.
  // Spec 10.7 AC27–AC31: Log result, queued through the outbox.
  const resultWriter = useResultMutations();
  const resultActions = useResultActions({ workout, writer: resultWriter, announce: setAnnouncement });

  const sectionActions = useSectionActions({
    workout,
    mutations: sectionMutations,
    structureLock,
    setBanner,
    announce: setAnnouncement,
    refetch: async () => {
      await refetchActive();
      return queryClient.getQueryData<WorkoutDetail | null>(WORKOUT_KEYS.active);
    },
    onGone: () => gone("gone"),
    offlineText: OFFLINE_MESSAGE,
    onMoved: revealMoved,
    couple: timedGrouping.couple,
  });
  // Spec 10.8 AC8: Move and Superset stay live while a regroup saves, but wait for the screen's own structure writes,
  // for a section action or a grouping Try again (they hold the lock while they group), and for a failed queue's re-read.
  const moveBusy = ownBusy || sectionActions.busy || timedGrouping.retrying || !regroup.accepting;

  // Minor 711: a card's sheets report open and closed, counted here, so they hold the offer off for as long as they're
  // open, not only when they open. Floored at 0, so a stray close can't stick it. The Workout menu isn't counted: it is an
  // inline disclosure that covers nothing and often stays open after a Finish → Cancel, so it only ends the offer when it
  // opens (final review), and its dialogs are counted on their own.
  const [openOverlays, setOpenOverlays] = useState(0);
  const onOverlayChange = useCallback((open: boolean) => setOpenOverlays((n) => Math.max(0, n + (open ? 1 : -1))), []);
  // Spec 17.5 AC8: anything that takes the screen over ends the offer, one made while it is open included (minor 430).
  const overlayOpen =
    pickerOpen || finishOpen || endEarlyOpen || discardOpen || changeTimeOpen || removing !== null || resultActions.sheet !== null || sectionActions.sheet !== null || openOverlays > 0;
  // Spec 17.5: the latest log's Undo, in the bar's status line.
  const undo = useUndoLastLog({
    exercises,
    ops: outboxState.ops,
    idMap: outboxState.idMap,
    rest,
    overlayOpen,
    select: selectCurrent,
    choiceNow: current.choiceNow,
    focusLeavesWith: (id) => {
      const leaving = current.currentId;
      return leaving !== null && leaving !== id && (headingRefs.current.get(leaving)?.closest("article")?.contains(document.activeElement) ?? false);
    },
    // Minor 767: Undo moves only if the lifter chose no card since the tap. Minor 713: when it does, it selects its card first,
    // so the gate's count, read here, already includes that choice.
    revealPanel: (set) => setRevealGate({ kind: "gone", set, choice: current.choiceNow() }),
    onFailure: (error) => void handleFailure("delete-set", error),
    announce: setAnnouncement,
  });

  /** Resolve a failed exercise-structure write per §5.8. */
  async function handleFailure(op: Operation, error: unknown, retry?: () => void, options: { refetched?: boolean } = {}) {
    reportUnexpected(op, error);
    const action = resolveFailure(op, error);
    switch (action.type) {
      case "gone":
        gone(action.reason);
        return;
      case "refetch":
        track("workout_conflict", { kind: "stale-position" });
        if (!options.refetched) await refetchActive();
        return;
      case "unavailable": {
        // The API answers 404 both for "workout gone" and "exercise not visible": refetch to tell.
        await refetchActive();
        const current = queryClient.getQueryData<WorkoutDetail | null>(WORKOUT_KEYS.active);
        if (!current || current.id !== workout.id) {
          gone("gone", { refetched: true });
        } else {
          track("workout_conflict", { kind: "unavailable" });
          setBanner({ tone: "warning", text: "That exercise isn't available" });
          void catalog.refresh(true);
        }
        return;
      }
      case "retired":
        track("workout_conflict", { kind: "retired" });
        setBanner({ tone: "warning", text: "That exercise has been retired and can't be added" });
        void catalog.refresh(true);
        return;
      case "unconfirmed":
        await refetchActive();
        setBanner({ tone: "warning", text: action.text, requestId: action.requestId });
        return;
      default: {
        const text = isNetworkFailure(error)
          ? OFFLINE_MESSAGE
          : action.type === "retry"
            ? action.text
            : "Something went wrong — try again";
        const requestId = "requestId" in action ? action.requestId : null;
        setBanner({ tone: "error", text, requestId, ...(retry ? { retry } : {}) });
      }
    }
  }

  async function addExercise(exercise: Exercise) {
    if (structureLock.current) return;
    structureLock.current = true;
    setBanner(null);
    setPickerOpen(false);
    setPending({ name: exercise.name });
    try {
      const added = await add.mutateAsync({ workoutId: workout.id, exerciseId: exercise.id, modality: exercise.modality });
      reveal.current = { id: added.id, focus: false };
      current.selectWhenAdded(added.id);
      // Spec 10.7 AC22: placed in a timed section (10.6's C4 line), it may join that section's superset.
      if (added.sectionId !== null) await timedGrouping.couple(added.sectionId, { join: added.id }, "added");
    } catch (error) {
      await handleFailure("add-exercise", error);
    } finally {
      setPending(null);
      structureLock.current = false;
    }
  }

  /**
   * Link / unlink / block move (Spec 10.1 §6.3, as amended by Spec 10.8): the list redraws at once and the change
   * joins the workout's queue; a tap is turned away only while add, remove or a section action holds the structure
   * lock. `useRegroup` already put the list back and re-read the workout on failure. A failed plain move (one position
   * PATCH) keeps 06.1's copy and Try again, which re-sends that same absolute position; any other
   * failed plan offers none (D7).
   */
  async function runRegroup(request: RegroupRequest, resend?: SessionPatch) {
    // Spec 10.8: only the screen's own writes (add, remove, a section action) turn a tap away; a regroup that is
    // saving doesn't, and this never takes the lock (`run` resolves when the whole queue stops).
    if (structureLock.own) return;
    const anchor = request.type === "move" ? request.id : request.upperId;
    const context = plannerRef.current.get(anchor);
    if (!context) return;
    // The segment as the cache has it now: a tap handled before the last redraw reached the screen plans from that redraw.
    const slots = freshSlots(queryClient.getQueryData<WorkoutDetail | null>(WORKOUT_KEYS.active), context.slots);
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
      setBanner({ tone: "error", text: OFFLINE_MESSAGE, requestId: null, ...(resend ? { retry: () => void runRegroup(request, resend) } : {}) });
    } else if (outcome.status === "failed") {
      const { retry } = outcome;
      if (retry !== null) {
        await handleFailure("move-exercise", outcome.error, () => void runRegroup(request, retry), { refetched: true });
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
    const failure = regroup.claimOrphan();
    if (!failure) return;
    const { op, retry, error } = failure;
    if (retry !== null && op.type === "move") void handleFailure("move-exercise", error, () => void runRegroup(op, retry), { refetched: true });
    else void handleFailure("regroup", error, undefined, { refetched: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- handleFailure / runRegroup are this render's; run only when a failure is parked
  }, [orphanedRegroup]);

  async function removeExercise(exercise: WorkoutExerciseDetail) {
    if (structureLock.current) return;
    structureLock.current = true;
    setBanner(null);
    setRemoving(null);
    try {
      await remove.mutateAsync({ id: exercise.id, setCount: exercise.sets.length });
    } catch (error) {
      await handleFailure("remove-exercise", error, () => void removeExercise(exercise));
    } finally {
      structureLock.current = false;
    }
  }

  // ---- finish (§5.6, §6.6) ---------------------------------------------------------------------

  /** The incomplete working sets (05.1 AC13's rule, D5): flag the rows, say how many, scroll to the first. */
  function showIncomplete(ids: readonly string[]) {
    track("finish_blocked", { incompleteCount: ids.length });
    scrollPending.current = ids.length > 0;
    setFlaggedIds(new Set(ids));
    setBanner({
      tone: "warning",
      text: `${ids.length} working ${ids.length === 1 ? "set is" : "sets are"} missing data. Fix or delete them, then finish again.`,
    });
  }

  /**
   * After the tap resolved: open the summary, which clears the active entry (Spec 06.4 D1). If the lifter already left
   * this screen, the summary never mounts, so clear the entry here instead — else the finished workout would come back
   * as an active session from cache. A queued finish carries how it was saved (Spec 06.7 §6.3 step 6).
   */
  function afterFinished(state?: { saved: "offline" | "slow" }) {
    if (mounted.current) {
      // Minor 696: marked as opened from Workouts' list, so a delete there goes Back to it.
      const entry = summaryEntryState(pathname, "/app/workouts");
      const next = entry || state ? { ...entry, ...state } : undefined;
      void navigate(`/app/workouts/${workout.id}`, next === undefined ? undefined : { state: next });
    } else if (queryClient.getQueryData<WorkoutDetail | null>(WORKOUT_KEYS.active)?.id === workout.id) {
      queryClient.removeQueries({ queryKey: WORKOUT_KEYS.active });
    }
  }

  /**
   * The one finish path (Spec 17.1 §6.7, Spec 06.7 §6.3): Finish and End workout early both call it. The local check,
   * then the end time read once, then `finishOrQueue`, which always resolves: a network, timeout or server failure is
   * the finish op's (AC3), so the `catch` is for programming errors only.
   */
  async function confirmFinish(endedEarly = false) {
    if (finishLock.current) return;
    finishLock.current = true;
    setBanner(null);
    try {
      // Spec 06.7 AC17: the server's incomplete-sets rule, checked on the projected workout first (offline too).
      const incomplete = findIncompleteWorkingSets(workout);
      if (incomplete.length > 0) {
        setFinishOpen(false);
        setEndEarlyOpen(false);
        showIncomplete(incomplete);
        return;
      }
      beginFinishTap(workout.id);
      const outcome = await finish.mutateAsync({
        id: workout.id,
        endedAt: finishEndedAt(workout.startedAt, workout.plannedDurationSeconds, new Date()),
        // Spec 10.5 AC13: only a one-off's checked box adds the key; a Retry uses the choice as it stands.
        keepRoutine: workout.routineIsOneOff && keepOneOffRef.current,
        // Spec 06.7 §6.2: the dialog's choices and the card's counts travel with the op, so a reload keeps them.
        meta: {
          startedAt: workout.startedAt,
          exerciseCount: exercises.length,
          setCount: totalSets,
          endedEarly,
          unloggedPlannedSets: unlogged.total,
          hadPlannedDuration: workout.plannedDurationSeconds !== null,
        },
      });
      setFinishOpen(false);
      setEndEarlyOpen(false);
      // Navigation stays out of the mutation hook: a response that lands after the lifter left this
      // screen must not yank them back across screens. A refused finish stays here: the workout reopens (AC29).
      if (outcome.status === "landed") afterFinished();
      else if (outcome.status === "queued") afterFinished({ saved: outcome.reason });
      // A refused finish stays here, and a tap whose screen already left has nothing to keep: end the guard now. A tap
      // that navigated ends it when this screen unmounts.
      if (outcome.status === "refused" || !mounted.current) endFinishTap();
    } catch (error) {
      endFinishTap();
      setFinishOpen(false);
      setEndEarlyOpen(false);
      reportUnexpected("finish", error);
      setBanner({ tone: "error", text: "Couldn't finish — try again", retry: () => void confirmFinish(endedEarly) });
    } finally {
      finishLock.current = false;
    }
  }

  // ---- discard (§5.7) ---------------------------------------------------------------------------

  async function confirmDiscard() {
    if (discardLock.current) return;
    discardLock.current = true;
    setBanner(null);
    try {
      await discard.mutateAsync({ id: workout.id, phase: "active", setCount: totalSets });
      setDiscardOpen(false);
    } catch (error) {
      setDiscardOpen(false);
      reportUnexpected("discard", error);
      const action = resolveFailure("discard", error);
      setBanner({
        tone: "error",
        text: isNetworkFailure(error)
          ? OFFLINE_MESSAGE
          : action.type === "retry"
            ? action.text
            : "Couldn't discard the workout — try again",
        requestId: "requestId" in action ? action.requestId : null,
        retry: () => void confirmDiscard(),
      });
    } finally {
      discardLock.current = false;
    }
  }

  function renderRow(row: SupersetRow, k: number, segment: SectionSegment) {
    const { exercise, bracket, line, label, linkedBelow } = row;
    const below = segment.rows[k + 1]?.exercise;
    const above = segment.rows[k - 1];
    const isCurrent = exercise.id === current.currentId;
    // Spec 17.7 AC19 (D5): the current card's joints, inside its Options; the joints between cards keep only the bracket.
    const linkAt = (joint: number): Pick<CardLink, "refusal" | "disabled"> => {
      const refusal = canLinkRule(segment.rows.map((r): SessionSlot => ({ id: r.exercise.id, group: r.exercise.supersetGroup })), joint);
      return { refusal: refusal.ok ? null : refusal.reason, disabled: moveBusy };
    };
    const linkAbove: CardLink | undefined =
      isCurrent && above
        ? { otherName: above.exercise.exerciseNameSnapshot, linked: above.linkedBelow, ...linkAt(k - 1), onToggle: () => void runRegroup({ type: "toggleLink", upperId: above.exercise.id, lowerId: exercise.id }) }
        : undefined;
    const linkBelow: CardLink | undefined =
      isCurrent && below
        ? { otherName: below.exerciseNameSnapshot, linked: linkedBelow, ...linkAt(k), onToggle: () => void runRegroup({ type: "toggleLink", upperId: exercise.id, lowerId: below.id }) }
        : undefined;
    return (
      <Fragment key={exercise.id}>
        <div className={bracket === "none" ? styles.slot : `${styles.slot} ${styles.grouped}`}>
          <SupersetBracket position={bracket} />
          {isCurrent ? (
            <ExerciseCard
              exercise={exercise}
              logExtra={mode === "finish"}
              targetLine={line}
              accessibleName={label}
              isFirst={k === 0}
              isLast={k === segment.rows.length - 1}
              structureBusy={structureBusy}
              moveBusy={moveBusy}
              flaggedIds={flagged}
              firstFlaggedId={firstFlaggedId}
              firstFlaggedRef={setFirstFlaggedRef}
              onMove={(direction) => void runRegroup({ type: "move", id: exercise.id, direction })}
              moveReasons={moveReasonsAt(segment, k, workout.exercises.length)}
              onRemove={() => (exercise.sets.length === 0 ? void removeExercise(exercise) : setRemoving(exercise))}
              unitPreference={unitPreference}
              onGone={gone}
              sync={sync}
              onDiscardOp={(opId) => outbox?.discard(opId)}
              firstFailedId={firstFailedId}
              failedRowRef={setFailedRowRef}
              headingRef={headingRefFor(exercise.id)}
              onLogged={onLogged}
              onOverlayChange={onOverlayChange}
              {...(undo.restore?.exerciseId === exercise.id ? { restore: undo.restore, onRestoreDone: undo.restoreDone } : {})}
              sections={workout.sections}
              linked={bracket !== "none"}
              onSection={(sectionId) => void sectionActions.setExerciseSection(exercise, sectionId)}
              {...(linkAbove ? { linkAbove } : {})}
              {...(linkBelow ? { linkBelow } : {})}
            />
          ) : (
            <CollapsedExercise
              exercise={exercise}
              summary={collapsedSummary(row, unitPreference)}
              accessibleName={label}
              sync={sync}
              onSelect={() => {
                undo.end();
                makeCurrent(exercise.id, true);
              }}
            />
          )}
        </div>
        {below ? (
          <div className={styles.joint}>
            <SupersetBracket position={linkedBelow ? "middle" : "none"} />
          </div>
        ) : null}
      </Fragment>
    );
  }

  const atSectionCap = workout.sections.length >= ROUTINE_SECTIONS_MAX;
  const shown: Banner | null = banner ?? (notice ? { tone: "info", text: notice } : null);
  const dismiss = banner === null ? onDismissNotice : undefined;
  const unsaved = pendingCount + failedCount;
  // Spec 06.7 AC21 (amends 06.2 AC16, 10.3 AC29, 10.7 AC39): queued writes no longer hold Finish — the finish op sends
  // after them (AC2). A write the server refused does: finishing past it would leave it behind (§6.7, D13).
  // Minor 642: refused rows, not ops, so a set whose create and edit both failed is one, as the banner says.
  const refused = failedRowCount(outboxState.ops, workout.id, outboxState.idMap);
  // Spec 06.7 AC29, §6.7: a refused finish op is the banner's memory; the workout is live again (AC19).
  const refusedFinish = useWaitingFinish(workout.id);
  const refusedOp = refusedFinish.failed ? refusedFinish.op : null;
  const refusedKind: RefusedKind | null =
    refusedOp === null
      ? null
      : refusedOp.failure?.blockedBy !== undefined
        ? failedCount > 0
          ? "blocked"
          : "other" // no refused set to point at: the blocking write was a note or timer entry, or was discarded (minor 621)
        : refusedOp.failure?.status === 409 && refusedOp.failure.type === "incomplete-working-sets"
          ? "incomplete"
          : refusedOp.failure?.status === 422
            ? "clock"
            : "other";
  // The server's 409 carries no ids (05.1 AC13): re-read (it may hold sets this screen hasn't seen), then flag them.
  const refusedOpId = refusedOp?.id ?? null;
  useEffect(() => {
    if (refusedKind !== "incomplete" || refusedOpId === null) return;
    void refetchActive().then(() => {
      if (!mounted.current) return;
      const fresh = queryClient.getQueryData<WorkoutDetail | null>(WORKOUT_KEYS.active);
      const ids = fresh ? findIncompleteWorkingSets(fresh) : [];
      track("finish_blocked", { incompleteCount: ids.length });
      scrollPending.current = ids.length > 0;
      setFlaggedIds(new Set(ids));
      setRereadFor(refusedOpId);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per refused op
  }, [refusedKind, refusedOpId]);
  // The screen reveals the current panel on open (17.1 AC9), which leaves a banner at the top above the fold: bring the
  // refused banner into view once per refused op, after that reveal (a flagged row's own scroll still comes later).
  const refusedRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    // Minor 637: once per op for the page, so a return to the workout keeps the reveal of the current panel.
    if (refusedOpId === null || !firstScrollOf(refusedOpId)) return;
    refusedRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [refusedOpId]);
  // Rows, not ops: a create and its edit are one row (minor 642), and the banner says what the line says (minor 697).
  const refusedDetail =
    refusedKind === null
      ? null
      : refusedDetailFor({
          kind: refusedKind,
          rereadDone: rereadFor === refusedOpId,
          flagged: flaggedIds.size,
          online: outboxState.online,
          refusedRows: refused,
          refusedSets: failedCount,
        });
  const refusedText = refusedKind === null ? null : refusedDetail === null ? REFUSED_LEAD : `${REFUSED_LEAD} ${refusedDetail}`;
  const finishDisabled = totalSets === 0 || setWritePending || structureBusy || refused > 0;
  // Spec 06.7 AC22: what Finish will do, said in both dialogs: no signal, or the sets that send first.
  const finishNote = !outboxState.online ? FINISH_OFFLINE_NOTE : pendingCount > 0 ? finishUnsentNote(pendingCount) : undefined;
  // Spec 17.1 §6.6: the bar's mode and the planned sets End early would skip.
  const unlogged = useMemo(() => unloggedPlanned(rows), [rows]);
  const mode = barMode(rows, current.currentId);
  const freeForm = unlogged.planned === 0;
  const barAction: BarAction =
    mode === "add"
      ? { kind: "add", disabled: structureBusy, onClick: () => setPickerOpen(true) }
      : mode === "finish"
        ? { kind: "finish", disabled: finishDisabled, onClick: openFinish }
        : { kind: "log" };
  // The unsaved kinds, said once by the status line and the Workout menu's End / Finish reason (minor 427).
  const unsavedKinds = [
    unsaved > 0 ? plural(unsaved, "set", "sets") : null,
    unsavedNoteCount > 0 ? plural(unsavedNoteCount, "note", "notes") : null,
    timerUnsaved > 0 ? RESULT_COPY.timerEntries(timerUnsaved) : null,
  ].filter((kind) => kind !== null);
  // Spec 06.7 AC21, D19: a refusal is the one thing to act on, so it takes the line and the reason by itself.
  const lockedText = refused > 0 ? finishLocked(refused) : null;
  const endReason = totalSets === 0 ? "Log a set first" : (lockedText ?? notSavedYet(unsavedKinds));
  // Spec 10.5 AC11: the line and checkbox only for a workout started from a one-off routine.
  const oneOff: FinishOneOff | undefined =
    workout.routineIsOneOff && workout.routineName !== null
      ? { name: workout.routineName, keep: keepOneOff, onKeepChange: setKeepOneOff, disabled: finish.isPending }
      : undefined;
  const endItem = {
    label: unlogged.total > 0 ? ("End workout early" as const) : ("Finish workout" as const),
    disabled: finishDisabled,
    reason: endReason,
    onClick: () => (unlogged.total > 0 ? openEndEarly() : openFinish()),
  };

  return (
    <LogActionContext.Provider value={logStore}>
    <Screen title="Workout">
      <RestLine workoutId={workout.id} />
      <WorkoutMenu
        leading={
          workout.plannedDurationSeconds === null ? (
            <SessionClock startedAt={workout.startedAt} />
          ) : (
            <p className={styles.took}>Took {formatMinutes(Math.round(workout.plannedDurationSeconds / 60))}</p>
          )
        }
        below={
          <div className={styles.startedRow}>
            <p className={styles.started}>Started {formatStartedAt(workout.startedAt, { today })}</p>
            <Button
              variant="secondary"
              disabled={structureBusy}
              onClick={() => {
                setChangeTimeKey((k) => k + 1);
                setChangeTimeOpen(true);
              }}
            >
              Change time
            </Button>
          </div>
        }
        endItem={endItem}
        onDiscard={() => setDiscardOpen(true)}
        onOpen={undo.end}
      />

      {refusedText !== null && refusedOp !== null ? (
        // Spec 06.7 AC29: Dismiss removes only the refused finish op; Finish again replaces it (AC2).
        <div ref={refusedRef}>
          <InlineNotice
            tone="error"
            requestId={refusedKind === "other" || refusedKind === "clock" ? (refusedOp.failure?.requestId ?? null) : null}
            onDismiss={() => outbox?.discard(refusedOp.id)}
          >
            {refusedText}
          </InlineNotice>
        </div>
      ) : null}
      {shown ? (
        <InlineNotice
          tone={shown.tone}
          requestId={shown.requestId}
          {...(shown.retry
            ? {
                actionLabel: "Try again",
                onAction: () => {
                  const retry = shown.retry;
                  setBanner(null);
                  retry?.();
                },
              }
            : {})}
          {...(dismiss ? { onDismiss: dismiss } : {})}
        >
          {shown.text}
        </InlineNotice>
      ) : null}
      <RetryingLine retrying={timedGrouping.retrying} />

      {outboxState.conflict ? (
        <InlineNotice tone="warning" actionLabel="Reload" onAction={() => window.location.reload()}>
          This workout is open in another tab. Reload to continue here.
        </InlineNotice>
      ) : null}

      {workout.routineNotes !== null ? <RoutineNotePanel name={workout.routineName} notes={workout.routineNotes} /> : null}

      <div className={styles.cards} aria-busy={regroup.saving || undefined}>
        {exercises.length === 0 && pending === null ? (
          <p className={styles.hint}>Add your first exercise</p>
        ) : null}
        {segments.map((segment) => {
          const body = segment.rows.map((row, k) => renderRow(row, k, segment));
          return segment.heading === null ? (
            <Fragment key={segment.key}>{body}</Fragment>
          ) : (
            <SessionSection
              key={segment.key}
              heading={segment.heading}
              notes={segment.notes}
              emptyText={SECTION_COPY.empty}
              empty={segment.rows.length === 0}
              timing={segment.timing}
              capLine={segmentCapLine(segment)}
              {...(segment.editable && segment.sectionId !== null
                ? { onEdit: () => sectionActions.openEdit(segment.sectionId!), editRef: sectionActions.editRefFor(segment.sectionId) }
                : {})}
              {...(segment.timing !== null && segment.sectionId !== null
                ? {
                    onLogResult: () => resultActions.open(segment.sectionId!),
                    logResultRef: resultActions.logResultRefFor(segment.sectionId),
                    sync: sync.get(segment.sectionId),
                    syncText: SYNC_TAG,
                  }
                : {})}
            >
              {body}
            </SessionSection>
          );
        })}
        {pending ? (
          <div className={styles.placeholder} aria-busy="true">
            <p>Adding {pending.name}…</p>
          </div>
        ) : null}
        {/* Spec 10.6 AC3–AC4: the list end is always there, so a section can be made before any exercise. */}
        <NewExercisesLine sections={workout.sections} />
        <div className={styles.listEnd}>
          {exercises.length > 0 ? (
            <Button variant="secondary" disabled={structureBusy} onClick={() => setPickerOpen(true)}>
              Add exercise
            </Button>
          ) : null}
          <Button
            variant="secondary"
            ref={sectionActions.addSectionRef}
            disabled={structureBusy || atSectionCap}
            {...(atSectionCap ? { "aria-describedby": SECTION_LIMIT_ID } : {})}
            onClick={sectionActions.openAdd}
          >
            {SECTION_COPY.addSection}
          </Button>
          {/* D14: a workout with no plan has no Finish mode, so Finish lives here. */}
          {exercises.length > 0 && freeForm ? (
            <Button variant="secondary" disabled={finishDisabled} onClick={openFinish}>
              Finish workout
            </Button>
          ) : null}
        </div>
        {atSectionCap ? (
          <p id={SECTION_LIMIT_ID} className={styles.limit}>
            {SECTION_COPY.limit}
          </p>
        ) : null}
      </div>

      <p role="status" data-testid="session-announcement">
        <VisuallyHidden>{announcement}</VisuallyHidden>
      </p>
      <SyncStatus
        pending={pendingCount}
        failed={failedCount}
        pendingNotes={notePending}
        failedNotes={noteFailed}
        pendingTimer={timerPending}
        failedTimer={timerFailed}
        online={outboxState.online}
        onRetry={() => outbox?.retryNow()}
        onDiscardFailed={() => outbox?.discardFailed(workout.id)}
        onShowFailed={firstFailed ? showFailed : null}
      />

      <ActionBar data-testid="session-bar" data-session-bar="" className={styles.sessionBar}>
        {/* Spec 17.4 AC10, AC11: one line, always reserved, so a message never moves the button under a thumb. Spec 17.5 AC2: Undo shares that line. */}
        {/* Minor 426: left-aligned from the offer through the undo's own line, so the text doesn't jump on the tap. */}
        <div className={styles.statusRow} {...(undo.offer || undo.undoText !== null ? { "data-undo": "" } : {})}>
          <p className={styles.sessionStatus} data-testid="session-status" data-session-status="">
            {statusLineText({
              undo: undo.undoText,
              messages: [
                totalSets === 0 ? "Log at least one set to finish" : null,
                lockedText ?? notSavedYet(unsavedKinds),
              ].filter((message) => message !== null),
              confirmation: undo.offer ? confirmationLine(undo.offer.row.setNumber, undo.offer.value) : null,
            })}
          </p>
          {undo.offer ? (
            <Button
              variant="secondary"
              className={styles.undo}
              aria-label={undoName(undo.offer.row.setNumber, undo.offer.value, undo.offer.exerciseName)}
              // A pointer tap never takes focus from Log (AC13).
              onMouseDown={(event) => event.preventDefault()}
              onClick={undo.undo}
            >
              Undo
            </Button>
          ) : null}
        </div>
        <LogBarButton action={barAction} />
      </ActionBar>

      <SectionDialogs
        actions={sectionActions}
        sections={workout.sections}
        structureBusy={structureBusy}
        timerLockFor={(sectionId) => {
          const state = sectionOpsState(outboxState.ops, sectionId);
          return state === "none" ? undefined : state === "failed" ? RESULT_COPY.timerLockedFailed : RESULT_COPY.timerLocked;
        }}
      />
      {resultActions.sheet ? (
        <ResultSheet
          key={resultActions.sheet.openCount}
          open
          section={resultActions.sheet.section}
          busy={resultActions.busy}
          formError={resultActions.formError}
          onCancel={resultActions.close}
          onSave={(draft) => void resultActions.save(draft)}
        />
      ) : null}
      <ExercisePicker open={pickerOpen} onPick={(exercise) => void addExercise(exercise)} onClose={() => setPickerOpen(false)} />
      <ChangeTimeSheet
        key={changeTimeKey}
        open={changeTimeOpen}
        workout={workout}
        mutation={retime}
        onClose={() => setChangeTimeOpen(false)}
        onSaved={() => setAnnouncement(EDIT_COPY.timeChanged)}
        onVanished={() => gone("gone")}
      />

      <ConfirmDialog
        open={removing !== null}
        title={removing ? `Remove ${removing.exerciseNameSnapshot}?` : "Remove exercise?"}
        confirmLabel="Remove"
        variant="danger"
        onConfirm={() => removing && void removeExercise(removing)}
        onCancel={() => setRemoving(null)}
      >
        <p>{removing ? `${plural(removing.sets.length, "set", "sets")} will be deleted.` : null}</p>
      </ConfirmDialog>

      <ConfirmDialog
        open={finishOpen}
        title="Finish workout?"
        confirmLabel="Finish"
        cancelLabel="Keep logging"
        busy={finish.isPending}
        onConfirm={() => void confirmFinish(false)}
        onCancel={() => setFinishOpen(false)}
      >
        <FinishDialogBody stats={dialogStats} unitPreference={unitPreference} unlogged={unlogged} {...(endsAt ? { endsAt } : {})} {...(oneOff ? { oneOff } : {})} {...(finishNote ? { sendNote: finishNote } : {})} />
      </ConfirmDialog>
      <EndEarlyDialog
        open={endEarlyOpen}
        unlogged={unlogged}
        stats={dialogStats}
        unitPreference={unitPreference}
        busy={finish.isPending}
        {...(endsAt ? { endsAt } : {})}
        {...(oneOff ? { oneOff } : {})}
        {...(finishNote ? { sendNote: finishNote } : {})}
        onConfirm={() => void confirmFinish(true)}
        onCancel={() => setEndEarlyOpen(false)}
      />

      <ConfirmDialog
        open={discardOpen}
        title="Discard this workout?"
        confirmLabel="Discard"
        variant="danger"
        busy={discard.isPending}
        onConfirm={() => void confirmDiscard()}
        onCancel={() => setDiscardOpen(false)}
      >
        <p>
          {totalSets === 0
            ? "Nothing has been logged yet."
            : `All ${plural(totalSets, "logged set", "logged sets")} will be deleted.`}
        </p>
      </ConfirmDialog>
    </Screen>
    </LogActionContext.Provider>
  );
}
