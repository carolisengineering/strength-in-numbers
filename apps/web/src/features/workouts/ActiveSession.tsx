import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate } from "react-router";
import { canLinkRule, ROUTINE_SECTIONS_MAX, type WorkoutDetail, type WorkoutExerciseDetail } from "@sin/core";

import { useUnitPreference } from "../me/useUnitPreference";
import { track } from "../../observability/track";
import { useScreenShown } from "../../observability/useScreenShown";
import { readKeepAwake } from "../../ui/keepAwake";
import { Button } from "../../ui/Button";
import { ConfirmDialog } from "../../ui/ConfirmDialog";
import { useSheetSession } from "../../ui/useSheetSession";
import { InlineNotice } from "../../ui/InlineNotice";
import { Screen } from "../../ui/Screen";
import { StatusAnnouncer, useStatusAnnouncer } from "../../ui/StatusAnnouncer";
import { ExercisePicker } from "../catalog/ExercisePicker";
import { SupersetBracket } from "../routines/SupersetBracket";
import { useCatalog } from "../catalog/useCatalog";
import { advanceAfterLog } from "./currentExercise";
import { useDraftStores } from "./drafts/DraftStoreContext";
import { RestLine } from "./RestLine";
import { restAfterLog } from "./restTimer";
import { useRestStore, useRestStores } from "./useRestTimer";
import { EntryRow, type LoggedEvent } from "./EntryRow";
import { Dock } from "./Dock";
import { DockBar } from "./DockBar";
import { createDockEditStore, DockEditContext, useDockEditing } from "./dockEdit";
import { DockEditForm } from "./DockEditForm";
import { useDockMode } from "../../ui/dockMode";
import { useDockSlot } from "../../ui/dockSlot";
import { CollapsedExercise, ExerciseCard, moveReasonsAt, type CardLink } from "./ExerciseCard";
import { EDIT_COPY, networkFailureText } from "./edit/editCopy";
import { ChangeTimeSheet } from "./changeTime/ChangeTimeSheet";
import { useChangeTime } from "./changeTime/useChangeTime";
import { formatStartedAt } from "./format";
import { LogActionContext, createLogActionStore } from "./logAction";
import { EndEarlyDialog } from "./EndEarlyDialog";
import type { BarAction } from "./LogBarButton";
import { findIncompleteWorkingSets } from "./incomplete";
import { isNetworkFailure } from "./outbox/classify";
import { useOutbox, useOutboxState } from "./outbox/OutboxContext";
import { failedRowCount, sectionOpsState, unsavedNotes, unsavedSets, unsavedTimerEntries } from "./outbox/ops";
import { ALL_FIXED, FINISH_OFFLINE_NOTE, REFUSED_LEAD, finishLocked, finishUnsentNote, incompleteAtTap } from "./outbox/finishMessages";
import { refusedDetailFor } from "./refusedDetail";
import { summaryEntryState } from "./summaryEntry";
import { RESULT_COPY } from "./result/resultCopy";
import { useResultActions } from "./result/useResultActions";
import { useResultMutations } from "./result/useResultMutations";
import { project } from "./outbox/project";
import { SyncStatus } from "./outbox/SyncStatus";
import { WORKOUT_KEYS, useWorkoutClient } from "./queries";
import { reportUnexpected } from "./reportUnexpected";
import { resolveFailure, type Operation } from "./sessionErrors";
import { RoutineNotePanel } from "./RoutineNotePanel";
import { NewExercisesLine } from "./sections/NewExercisesLine";
import { ExerciseList, listClasses } from "./ExerciseList";
import { RemoveExerciseDialog } from "./RemoveExerciseDialog";
import { SectionResultSheet } from "./SectionResultSheet";
import { SECTION_COPY } from "./sections/sectionCopy";
import { SectionDialogs } from "./sections/SectionDialogs";
import { useSectionActions } from "./sections/useSectionActions";
import { useSectionMutations } from "./sections/useSectionMutations";
import { sectionSegments, segmentSlots, type SectionSegment } from "./sectionSegments";
import { SessionBar } from "./SessionBar";
import { SessionClock } from "./SessionClock";
import { collapsedSummary } from "./summaryLine";
import { supersetRows, type SupersetRow } from "./supersetRows";
import { finishStatsFor, formatMinutes } from "./finishStats";
import { FinishDialogBody, type FinishOneOff } from "./FinishDialog";
import { finishEndedAt } from "./timestamps";
import { beginFinishTap } from "./finishTap";
import { useCurrentExercise } from "./useCurrentExercise";
import { useSessionReveal } from "./useSessionReveal";
import { useGonePath } from "./useGonePath";
import { LiveCardContext, type LiveCard } from "./liveCard";
import { useExerciseStructure } from "./useExerciseStructure";
import { useFlaggedRows } from "./useFlaggedRows";
import { useRefusedFinish } from "./useRefusedFinish";
import { useRegroup } from "./useRegroup";
import { useKeepMoveFocus, useStructureLock } from "./useStructureLock";
import { rereadFresh } from "./readGuard";
import { RetryingLine } from "./RetryingLine";
import { useTimedGrouping } from "./sections/useTimedGrouping";
import { useKeepScreenAwake } from "./useKeepScreenAwake";
import { notSavedYet, setListed } from "./undoOffer";
import { useUndoLastLog } from "./useUndoLastLog";
import { useToday } from "./useToday";
import { WorkoutMenu } from "./WorkoutMenu";
import { barMode, unloggedPlanned } from "./unloggedPlanned";
import {
  useAddExercise,
  useDeleteWorkout,
  useFinishWorkout,
  useIsSetWritePending,
  useRemoveExercise,
} from "./useWorkoutMutations";
import styles from "./ActiveSession.module.css";
import { plural } from "../../ui/text";
import { OFFLINE_TEXT, type Banner } from "./messages";
import { countSets } from "./countSets";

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

/** A structure write, finish or discard that failed at the network (Spec 06.2 AC15). */
const SECTION_LIMIT_ID = "session-section-limit";
/** Spec 10.7 AC39: a timed section's heading tag. */
const SYNC_TAG = { pending: RESULT_COPY.notSaved, failed: RESULT_COPY.notSavedFailed } as const;


/**
 * The in-progress workout (Spec 06.1 §5.3): one current exercise card (Spec 17.1), the others collapsed, a sticky action bar, the exercise picker,
 * Finish and Discard. Exercise-structure writes (add / move / regroup / remove, Spec 10.1) are serialised: each changes
 * sibling `position`s, and the next move's arithmetic comes from the list on screen, so one write plus
 * its refetch at a time (§6.3).
 */
export function ActiveSession({ workout, notice, onDismissNotice, onGone }: ActiveSessionProps) {
  useScreenShown("active-session", true); // Spec 13.2 AC24: it renders only with its workout
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const client = useWorkoutClient();
  const catalog = useCatalog();
  const add = useAddExercise();
  const regroup = useRegroup();
  const remove = useRemoveExercise();
  const finish = useFinishWorkout();
  const discard = useDeleteWorkout();
  const retime = useChangeTime({ where: "live", client, cacheKey: WORKOUT_KEYS.active });
  // The sheet stays mounted from the first render, keyed by its session, so each opening is a new form.
  const changeTimeSheet = useSheetSession();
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
  const [banner, setBanner] = useState<Banner | null>(null);
  // Minor 1131: a banner belongs to the workout it was raised on. `WorkoutsScreen` renders this screen with no key (a
  // key would reset the whole screen; owner, 2026-12-07), so when the workout shown changes, its banner goes, by
  // React's "adjust state when a prop changes". Keyed on the id: a new read of the same workout keeps it.
  const [bannerFor, setBannerFor] = useState(workout.id);
  if (bannerFor !== workout.id) {
    setBannerFor(workout.id);
    setBanner(null);
  }
  // Synchronous guards: React state would not have updated before a second tap lands.
  const structureLock = useStructureLock(regroup.isSaving);
  const finishLock = useRef(false);
  // Minor 639: ends this screen's latest Finish tap, and only that one. The workout shown can change under this screen.
  const endTap = useRef<(() => void) | null>(null);
  const discardLock = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      // Spec 06.7: a tap that navigated keeps the guard until this screen is gone (code review: clearing it right after
      // navigate() could let the Workouts screen draw the waiting card for a frame before the route commits).
      endTap.current?.();
    };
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
  // Spec 17.9 D1, AC8: on a tall enough screen, inside a shell that has a dock slot, the current exercise's panel and
  // the bar are drawn in the slot; otherwise (and outside the shell) the card draws its panel as before.
  const dockMode = useDockMode();
  const dockSlot = useDockSlot();
  // Minor 1357: inside the shell, before its slot has attached, a screen that will dock waits one commit with no panel
  // or bar, so neither is mounted inline and then moved.
  const awaitingSlot = dockMode !== "inline" && dockSlot === null;
  const docked = dockMode !== "inline" && dockSlot !== null && dockSlot !== undefined;
  const unitPreference = useUnitPreference();
  const totalSets = countSets(exercises);
  // Refactor PR 12b: the heading, moved-card, open-panel and after-log reveals, their effects in the order they had in
  // the screen.
  const { headingRefs, revealNext, makeCurrent, revealPanel, revealMoved } = useSessionReveal({
    workout,
    segments,
    exercises,
    current,
    readActive: () => queryClient.getQueryData<WorkoutDetail | null>(WORKOUT_KEYS.active),
    ready: !awaitingSlot,
  });

  const [logStore] = useState(createLogActionStore);
  const { announcement, announce: setAnnouncement } = useStatusAnnouncer();
  // Spec 17.9 Phase B: a logged set loaded into the dock. The store holds the tap; the edit is live only while docked,
  // on the current exercise, and while the set is still listed there, read from the list so a queued set's key swap
  // carries the server id into its Save. Declared before `useRefusedFinish`, whose effects must stay the screen's last.
  const [dockEditStore] = useState(createDockEditStore);
  const dockEditing = useDockEditing(dockEditStore);
  // AC24 (review minor): a row tap that a changed edit keeps is said, not silent; the row is a toggle that didn't move.
  useEffect(() => dockEditStore.onRefused((kept) => setAnnouncement(`Save or cancel set ${kept.setNumber} first`)), [dockEditStore, setAnnouncement]);
  const liveEdit = useMemo(() => {
    if (!docked || dockEditing === null || dockEditing.exerciseId !== current.currentId) return null;
    const exercise = rows.find((row) => row.exercise.id === dockEditing.exerciseId)?.exercise;
    const set = exercise?.sets.find((row) => setListed([dockEditing.set], row));
    return exercise && set ? { exercise, set } : null;
  }, [docked, dockEditing, current.currentId, rows]);
  // Design call 5: another exercise chosen, the inline fallback, or the set gone from the list ends the edit.
  useEffect(() => {
    if (dockEditing !== null && liveEdit === null) dockEditStore.end();
  }, [dockEditing, liveEdit, dockEditStore]);
  const liveEditKey = liveEdit === null ? null : (liveEdit.set.clientGeneratedId ?? liveEdit.set.id);
  const liveEditRef = useRef(liveEdit);
  liveEditRef.current = liveEdit;
  useEffect(() => {
    const edit = liveEditRef.current;
    if (liveEditKey !== null && edit !== null) setAnnouncement(`Editing set ${edit.set.setNumber} of ${edit.exercise.exerciseNameSnapshot}`);
  }, [liveEditKey, setAnnouncement]);
  const currentIdRef = useRef<string | null>(current.currentId);
  useLayoutEffect(() => {
    currentIdRef.current = current.currentId;
  });

  /**
   * Spec 17.1 AC14–AC15 and AC41–AC42: after a log, read the cache the log just wrote (this render's `rows` may not
   * hold the new set yet). The rest is decided first and always (a typed-since-tap log still rests); then current moves
   * per `advanceAfterLog`, never when the lifter typed since the tap and never when they already moved elsewhere.
   */
  // Spec 17.9 AC12, AC20: is focus in this exercise's entry panel? Inline the panel is in its card; docked it is the dock's
  // form, which is always the current exercise's (the bar's button is in the slot too, but outside the form).
  function focusInPanelOf(exerciseId: string): boolean {
    const focused = document.activeElement;
    if (headingRefs.current.get(exerciseId)?.closest("article")?.contains(focused)) return true;
    return docked && focused !== null && exerciseId === current.currentId && (dockSlot?.querySelector("form")?.contains(focused) ?? false);
  }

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
    revealPanel({ kind: "count", sets: countSets(fresh.exercises), choice: current.choiceNow() });
    if (next === exerciseId) return;
    // Logged by Enter: focus sat in the panel that unmounts now, so hand it to the new card's heading. Logged from the
    // bar: the bar's button keeps it (AC29).
    const focusInPanel = focusInPanelOf(exerciseId);
    revealNext(next, focusInPanel);
    current.advanceFrom(exerciseId, next);
    // The panel that announced "Set N logged" unmounts with the advance, so the screen says it.
    const nextName = freshRows.find((r) => r.exercise.id === next)?.exercise.exerciseNameSnapshot ?? "";
    setAnnouncement(`Set ${set.setNumber} logged. Next: ${nextName}`);
  }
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
  // Refactor PR 12c: the flagged and failed rows, their refs and their two scroll effects, where the outbox block's
  // effects were.
  const { flaggedIds, flagged, flagsDrawn, firstFlaggedId, setFirstFlaggedRef, firstFailedId, setFailedRowRef, firstFailed, showFailed, flagAndScroll } =
    useFlaggedRows({ workout, exercises, sync, current, onShowFailed: () => undo.end() });

  const refetchActive = () => queryClient.invalidateQueries({ queryKey: WORKOUT_KEYS.active });

  // BL-35's gone path (§5.8): a `finished` leaves at once; a `gone` re-reads `/active` first, unless the caller already
  // has, and leaves only a workout the server no longer has live. Each caller passes this render's workout id.
  const gone = useGonePath({ queryClient, workoutId: workout.id, drafts, restStores, onGone });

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
      const landed = await rereadFresh(queryClient, WORKOUT_KEYS.active);
      return { workout: queryClient.getQueryData<WorkoutDetail | null>(WORKOUT_KEYS.active), landed };
    },
    onGone: (options) => gone(workout.id, "gone", options),
    offlineText: OFFLINE_TEXT,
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
    pickerOpen || finishOpen || endEarlyOpen || discardOpen || changeTimeSheet.open || removing !== null || resultActions.sheet !== null || sectionActions.sheet !== null || openOverlays > 0;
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
      return leaving !== null && leaving !== id && focusInPanelOf(leaving);
    },
    // Minor 767: Undo moves only if the lifter chose no card since the tap. Minor 713: when it does, it selects its card first,
    // so the gate's count, read here, already includes that choice.
    revealPanel: (set) => revealPanel({ kind: "gone", set, choice: current.choiceNow() }),
    onFailure: (error) => void handleFailure("delete-set", error),
    announce: setAnnouncement,
  });

  /** Resolve a failed exercise-structure write per §5.8. */
  async function handleFailure(op: Operation, error: unknown, retry?: () => void, options: { refetched?: boolean } = {}) {
    reportUnexpected(op, error);
    const action = resolveFailure(op, error);
    switch (action.type) {
      case "gone":
        gone(workout.id, action.reason);
        return;
      case "refetch":
        track("workout_conflict", { kind: "stale-position" });
        if (!options.refetched) await refetchActive();
        return;
      case "unavailable": {
        // The API answers 404 both for "workout gone" and "exercise not visible": refetch to tell.
        const landed = await rereadFresh(queryClient, WORKOUT_KEYS.active);
        const current = queryClient.getQueryData<WorkoutDetail | null>(WORKOUT_KEYS.active);
        if (!current || current.id !== workout.id) {
          // Acts for this workout only because the await resumes before React draws the one the re-read brought (minor 1294).
          gone(workout.id, "gone", { refetched: landed });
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
      case "unconfirmed": {
        await refetchActive();
        // Minor 1213: the add was on this workout; a screen that now shows another one says nothing about it.
        const current = queryClient.getQueryData<WorkoutDetail | null>(WORKOUT_KEYS.active);
        if (current?.id === workout.id) setBanner({ tone: "warning", text: action.text, requestId: action.requestId });
        return;
      }
      default: {
        const text = isNetworkFailure(error)
          ? networkFailureText(error, retry !== undefined) // 1058: a regroup timeout took too long (1072: not if offline); 1071: no Try again
          : action.type === "retry"
            ? action.text
            : "Something went wrong — try again";
        const requestId = "requestId" in action ? action.requestId : null;
        setBanner({ tone: "error", text, requestId, ...(retry ? { retry } : {}) });
      }
    }
  }

  // Refactor PR 8b: add, remove, Move / Superset and a parked regroup failure, shared with the edit screen.
  const { runRegroup, addExercise, removeExercise, headingRefFor } = useExerciseStructure({
    segments,
    headingRefs,
    regroup,
    structureLock,
    moveFocus,
    readDetail: () => queryClient.getQueryData<WorkoutDetail | null>(WORKOUT_KEYS.active),
    offlineText: OFFLINE_TEXT,
    setBanner,
    handleFailure,
    add: (exercise) => add.mutateAsync({ workoutId: workout.id, exerciseId: exercise.id, modality: exercise.modality }),
    remove: (exercise) => remove.mutateAsync({ id: exercise.id, setCount: exercise.sets.length }),
    onAdded: (added) => {
      revealNext(added.id, false);
      current.selectWhenAdded(added.id);
    },
    onRemoved: () => {},
    couple: timedGrouping.couple,
    setPending,
    setPickerOpen,
    setRemoving,
  });

  // ---- finish (§5.6, §6.6) ---------------------------------------------------------------------

  /** The incomplete working sets (05.1 AC13's rule, D5): flag the rows, say how many, scroll to the first. */
  function showIncomplete(ids: readonly string[]) {
    track("finish_blocked", { incompleteCount: ids.length });
    flagAndScroll(ids, workout); // minor 1079: the ids come from the workout on screen
    setBanner({ tone: "warning", text: incompleteAtTap(ids.length), incompleteSets: ids });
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
      // The lifter left and the finish is still queued (a landed one's entry is already `null`, `finishLanding`). Removed,
      // not `null`: the server still has the workout live. The render its landing causes reads the entry afresh.
      queryClient.removeQueries({ queryKey: WORKOUT_KEYS.active });
    }
  }

  // Minor 1215: the banner's Try again calls this render's `confirmFinish` (as `useFlaggedRows`' `onShowFailedRef`
  // does), so it checks and finishes the workout on screen now, not the one the failed tap saw.
  const confirmFinishRef = useRef(confirmFinish);
  useLayoutEffect(() => {
    confirmFinishRef.current = confirmFinish;
  });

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
      endTap.current = beginFinishTap(workout.id);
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
      if (outcome.status === "refused" || !mounted.current) endTap.current?.();
    } catch (error) {
      endTap.current?.();
      setFinishOpen(false);
      setEndEarlyOpen(false);
      reportUnexpected("finish", error);
      setBanner({ tone: "error", text: "Couldn't finish — try again", retry: () => void confirmFinishRef.current(endedEarly) });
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
          ? OFFLINE_TEXT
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

  // Refactor PR 12d: what every card on this screen shares, provided once around the list. Memoized; `useGonePath`
  // returns one function for the screen's life, so the value changes only when an input does.
  const liveCard = useMemo<LiveCard>(
    () => ({
      sync,
      flaggedIds: flagged,
      firstFlaggedId,
      firstFlaggedRef: setFirstFlaggedRef,
      firstFailedId,
      failedRowRef: setFailedRowRef,
      onDiscardOp: (opId) => outbox?.discard(opId),
      onGone: (reason) => gone(workout.id, reason),
      onOverlayChange,
    }),
    [sync, flagged, firstFlaggedId, setFirstFlaggedRef, firstFailedId, setFailedRowRef, outbox, gone, workout.id, onOverlayChange],
  );

  function renderRow(row: SupersetRow, k: number, segment: SectionSegment) {
    const { exercise, bracket, line, label, linkedBelow } = row;
    const below = segment.rows[k + 1]?.exercise;
    const above = segment.rows[k - 1];
    const isCurrent = exercise.id === current.currentId;
    // Spec 17.7 AC19 (D5): the current card's joints, inside its Options; the joints between cards keep only the bracket.
    const linkAt = (joint: number): Pick<CardLink, "refusal" | "disabled"> => {
      const refusal = canLinkRule(segmentSlots(segment), joint);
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
        <div className={bracket === "none" ? listClasses.slot : `${listClasses.slot} ${listClasses.grouped}`}>
          <SupersetBracket position={bracket} />
          {isCurrent ? (
            <ExerciseCard
              exercise={exercise}
              panel={!docked && !awaitingSlot}
              logExtra={mode === "finish"}
              targetLine={line}
              accessibleName={label}
              isFirst={k === 0}
              isLast={k === segment.rows.length - 1}
              structureBusy={structureBusy}
              moveBusy={moveBusy}
              onMove={(direction) => void runRegroup({ type: "move", id: exercise.id, direction })}
              moveReasons={moveReasonsAt(segment, k, workout.exercises.length)}
              onRemove={() => (exercise.sets.length === 0 ? void removeExercise(exercise) : setRemoving(exercise))}
              unitPreference={unitPreference}
              headingRef={headingRefFor(exercise.id)}
              onLogged={onLogged}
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
          <div className={listClasses.joint}>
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
  // Refactor PR 12c: the refused finish op, its re-read and the banner's scroll. No effect is declared after it, so its
  // passive effects, the banner's scroll among them, are the screen's last: that scroll follows the open-panel reveal
  // (Spec 06.7 AC29, 17.1 AC9).
  // Minor 1080: the tap-time banner counts the sets flagged at its own tap that are still incomplete, so a refused
  // Finish's re-read landing later (which sets other flags) doesn't change its count.
  const tapLeft = useMemo(() => {
    if (!banner?.incompleteSets) return 0;
    const open = new Set(findIncompleteWorkingSets(workout));
    return banner.incompleteSets.filter((id) => open.has(id)).length;
  }, [banner, workout]);
  const { refusedOp, refusedKind, rereadDone, bannerRef } = useRefusedFinish({ workout, failedCount, flagAndScroll, refetchActive, mounted, ready: !awaitingSlot });
  // Rows, not ops: a create and its edit are one row (minor 642), and the banner says what the line says (minor 697).
  const refusedDetail =
    refusedKind === null
      ? null
      : refusedDetailFor({
          kind: refusedKind,
          rereadDone,
          flagged: flagged.size,
          flagsSet: flaggedIds.size,
          flagsDrawn,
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
  // §6.3: while a set is being edited the bar's button is its Save, whatever mode the bar would be in (AC21).
  const barAction: BarAction =
    liveEdit !== null
      ? { kind: "log" }
      : mode === "add"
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

  const sessionBar = (
    <SessionBar undo={undo} totalSets={totalSets} lockedText={lockedText} unsavedKinds={unsavedKinds} barAction={barAction} editing={liveEdit !== null} />
  );
  // Spec 17.9 AC10: the dock's panel is the same `EntryRow` the card draws inline, keyed by the exercise, with the props
  // `renderRow` gives the card; it publishes to the same `logAction` store, so the bar reads it as before.
  const currentExercise = docked ? (rows.find((row) => row.exercise.id === current.currentId)?.exercise ?? null) : null;
  const dockPanel =
    liveEdit !== null && dockMode !== "inline" ? (
      <DockEditForm
        key={liveEditKey}
        set={liveEdit.set}
        exercise={liveEdit.exercise}
        unitPreference={unitPreference}
        form={dockMode}
        onGone={liveCard.onGone}
      />
    ) : currentExercise === null ? null : (
      <EntryRow
        key={currentExercise.id}
        form={dockMode}
        exercise={currentExercise}
        unitPreference={unitPreference}
        onGone={liveCard.onGone}
        onLogged={onLogged}
        {...(mode === "finish" ? { logExtra: true } : {})}
        {...(undo.restore?.exerciseId === currentExercise.id ? { restore: undo.restore, onRestoreDone: undo.restoreDone } : {})}
      />
    );

  return (
    <LogActionContext.Provider value={logStore}>
    <DockEditContext.Provider value={dockEditStore}>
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
              onClick={() => changeTimeSheet.show(true)}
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
        <div ref={bannerRef}>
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
          {/* minor 1080: the tap's own count; the row markers still follow `flagged` */}
          {shown.incompleteSets ? (tapLeft > 0 ? incompleteAtTap(tapLeft) : ALL_FIXED) : shown.text}
        </InlineNotice>
      ) : null}
      <RetryingLine retrying={timedGrouping.retrying} />

      {outboxState.conflict ? (
        <InlineNotice tone="warning" actionLabel="Reload" onAction={() => window.location.reload()}>
          This workout is open in another tab. Reload to continue here.
        </InlineNotice>
      ) : null}

      {workout.routineNotes !== null ? <RoutineNotePanel name={workout.routineName} notes={workout.routineNotes} /> : null}

      <LiveCardContext.Provider value={liveCard}>
        <ExerciseList
          busy={regroup.saving}
          hint="Add your first exercise"
          empty={exercises.length === 0}
          segments={segments}
          renderRow={renderRow}
          sectionActions={sectionActions}
          resultActions={resultActions}
          sectionExtras={(segment) => ({ sync: sync.get(segment.sectionId!), syncText: SYNC_TAG })}
          pending={pending}
        >
          {/* Spec 10.6 AC3–AC4: the list end is always there, so a section can be made before any exercise. */}
          <NewExercisesLine sections={workout.sections} />
          <div className={listClasses.listEnd}>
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
            <p id={SECTION_LIMIT_ID} className={listClasses.limit}>
              {SECTION_COPY.limit}
            </p>
          ) : null}
        </ExerciseList>
      </LiveCardContext.Provider>

      <StatusAnnouncer announcement={announcement} testId="session-announcement" />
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

      {dockSlot && dockMode !== "inline"
        ? createPortal(<Dock form={dockMode} panel={dockPanel} bar={<DockBar sessionBar={sessionBar} />} />, dockSlot)
        : awaitingSlot
          ? null
          : sessionBar}

      <SectionDialogs
        actions={sectionActions}
        sections={workout.sections}
        structureBusy={structureBusy}
        timerLockFor={(sectionId) => {
          const state = sectionOpsState(outboxState.ops, sectionId);
          return state === "none" ? undefined : state === "failed" ? RESULT_COPY.timerLockedFailed : RESULT_COPY.timerLocked;
        }}
      />
      <SectionResultSheet actions={resultActions} />
      <ExercisePicker open={pickerOpen} onPick={(exercise) => void addExercise(exercise)} onClose={() => setPickerOpen(false)} />
      <ChangeTimeSheet
        key={changeTimeSheet.sessionKey}
        open={changeTimeSheet.open}
        workout={workout}
        mutation={retime}
        onClose={changeTimeSheet.hide}
        onSaved={() => setAnnouncement(EDIT_COPY.timeChanged)}
        onVanished={() => gone(workout.id, "gone")}
      />

      <RemoveExerciseDialog exercise={removing} onConfirm={(exercise) => void removeExercise(exercise)} onCancel={() => setRemoving(null)} />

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
    </DockEditContext.Provider>
    </LogActionContext.Provider>
  );
}
