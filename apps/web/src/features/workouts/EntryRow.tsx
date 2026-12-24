import { useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useReducer, useRef, useState, type KeyboardEvent } from "react";
import type { SetEntry, WorkoutExerciseDetail } from "@sin/core";

import { reportError } from "../../observability/reportError";
import { Button } from "../../ui/Button";
import { useDraftPersistence, useRestoredDraft } from "./drafts/useDraftPersistence";
import { DOUBLE_TAP_MS, LogActionContext, logLabel } from "./logAction";
import { nextPlanned, setLabel, setTarget } from "./plannedSets";
import { reportUnexpected } from "./reportUnexpected";
import { resolveFailure, type GoneReason } from "./sessionErrors";
import { RestReadout } from "./RestReadout";
import { SetFields, type DraftEditField } from "./SetFields";
import { createDraftReducer, parseDraft, seedDraft, setValuesKey, splitSetFieldErrors, unitDefaultsFor, type DraftField } from "./setDraft";
import { setListed } from "./undoOffer";
import { useCreateSet } from "./useWorkoutMutations";
import { useRestSlotPlacement } from "./useRestSlotPlacement";
import styles from "./EntryRow.module.css";
import type { DockMode } from "../../ui/dockMode";

const reduceDraft = createDraftReducer(() => crypto.randomUUID());

/** The free-text inputs: only these can show a client-side message once touched (units and type are radios). */
const TEXT_FIELDS: ReadonlySet<string> = new Set(["weight", "reps", "distance", "minutes", "seconds", "calories"]);

/**
 * What a draft was seeded from: the logged count and everything `seedDraft` reads from the last set. Spec 17.4 AC7: the
 * draft can carry that set's values, so correcting it must re-seed an untouched draft, or one tap records the mistake.
 */
function seedKeyOf(count: number, last: SetEntry | undefined): string {
  return last === undefined ? String(count) : `${count}|${setValuesKey(last)}`;
}

export interface LoggedEvent {
  readonly exerciseId: string;
  readonly set: SetEntry;
  /** False when the lifter typed between the tap and the response (06.1 §6.5): they are mid-entry, so nothing moves. */
  readonly advance: boolean;
  /** The set went past the plan ("Extra set"). */
  readonly wasExtra: boolean;
  /** The tapped Log label without "Log " (Spec 17.5 AC1): "47.5 × 6", "1:30". */
  readonly value: string;
}

/** Spec 17.5 AC11: an undone set to take back into the draft, once. */
export interface DraftRestore {
  readonly token: number;
  readonly exerciseId: string;
  readonly set: SetEntry;
}


export interface EntryRowProps {
  exercise: WorkoutExerciseDetail;
  unitPreference: "kg" | "lb";
  /** The workout is gone or finished elsewhere (§5.8 gone path); `reason` feeds `workout_conflict`. */
  onGone: (reason: GoneReason) => void;
  /** Spec 17.1 §6.5: called LAST after a successful log, once this row's own bookkeeping is done. */
  onLogged?: (event: LoggedEvent) => void;
  /** Spec 17.1 AC27: in Finish mode the panel stays, with a secondary button for a set past the plan. */
  logExtra?: boolean;
  /** Spec 17.5 AC11: applied once the set has left the list, unless the draft is edited; `onRestoreDone` fires either way. */
  restore?: DraftRestore;
  onRestoreDone?: (token: number) => void;
  /**
   * Spec 17.9: where the panel is drawn. `"inline"` (the default) is the card's panel, exactly as before; `"full"` and
   * `"compact"` are the dock's forms: the stepper rows take option B (§5.2), the rest slot stays on the label row
   * (AC16), and the form carries `data-dock-form` for the dock's layout.
   */
  form?: DockMode;
}

/**
 * The current-set panel (Spec 06.1 §5.4, D13; Spec 17.1 §6.5): a **draft, not a server row**. It is logged from
 * the bottom bar, which reads this row's action from the `logAction` store; it becomes a row only when logged, and then it is already complete (`isComplete: true`), so the strict gate (05.1
 * D14) and the finish rule hold by construction. The draft starts from the last logged set (D14).
 * Each attempt carries one `clientGeneratedId`, kept across failures and re-minted only after a
 * success (§6.5), so a retry after a lost response cannot log the set twice.
 */
export function EntryRow({ exercise, unitPreference, onGone, onLogged, logExtra, restore, onRestoreDone, form = "inline" }: EntryRowProps) {
  const docked = form !== "inline";
  const idPrefix = useId();
  const create = useCreateSet();
  const defaults = unitDefaultsFor(unitPreference, exercise.modalitySnapshot);
  const count = exercise.sets.length;
  const plannedSets = exercise.plannedSets;
  // Spec 06.5 §6.3: a stored, edited draft wins over the seed. It gets a fresh attemptKey (never stored)
  // and starts touched, so the 10.2 re-seed below can never overwrite it.
  const restored = useRestoredDraft(exercise.workoutId, exercise.id);
  const [draft, dispatch] = useReducer(reduceDraft, undefined, () =>
    restored
      ? { ...restored, rpe: "", attemptKey: crypto.randomUUID() } // Spec 17.1 Phase A: no hidden RPE in a new set
      : seedDraft({ plannedSets, sets: exercise.sets, defaults, attemptKey: crypto.randomUUID() }),
  );
  // Spec 10.2 AC25, 17.4 AC7. `seededFor` is the list the draft was last built for. If the count or the last set
  // changes by any route other than this row's own log (a delete or correction from the edit sheet, another device
  // logging), an UNTOUCHED draft follows it and an edited one is never overwritten. Adjusting state while rendering is
  // React's pattern for "state derived from a changed prop"; this row's own log sets `seededFor` ahead of the prop, so
  // it never re-seeds itself.
  const seedKey = seedKeyOf(count, exercise.sets.at(-1));
  const [seededFor, setSeededFor] = useState(seedKey);
  const [untouched, setUntouched] = useState(restored === undefined);
  const drafts = useDraftPersistence({ workoutId: exercise.workoutId, workoutExerciseId: exercise.id, draft, untouched });
  if (seededFor !== seedKey) {
    setSeededFor(seedKey);
    if (untouched) dispatch({ type: "seed", plannedSets, sets: exercise.sets, defaults });
  }
  // Spec 17.5 AC11: after the re-seed above, so this dispatch queues second and wins. The query cache tells observers a
  // moment after the delete resolves, so a render can hold the old list: the restore waits until the row has left.
  const [restoredToken, setRestoredToken] = useState<number | null>(null);
  const [announcement, setAnnouncement] = useState("");
  // Minor 449: the row's successful logs; More closes when it changes, and on nothing else.
  const [logCount, setLogCount] = useState(0);
  if (restore && restore.exerciseId === exercise.id && restore.token !== restoredToken && !setListed(exercise.sets, restore.set)) {
    setRestoredToken(restore.token);
    setAnnouncement(""); // AC13: a re-log repeats "Set N logged", and a live region says nothing when its words don't change
    if (untouched) dispatch({ type: "restore", set: restore.set, defaults });
  }
  const [touched, setTouched] = useState<ReadonlySet<DraftField>>(new Set());
  const [serverErrors, setServerErrors] = useState<Partial<Record<DraftField, string>>>({});
  const [formError, setFormError] = useState<{ text: string } | null>(null);
  const inFlight = useRef(false); // synchronous guard against a double tap
  // Spec 06.2: a queued log resolves at once, so the busy button no longer spans a double tap. A second
  // tap within this window with nothing typed in between is the same tap, not a second set.
  const lastLoggedAt = useRef(Number.NEGATIVE_INFINITY);
  const firstTouchAt = useRef<number | null>(null);
  const edited = useRef(restored !== undefined);
  // True once the lifter types after tapping Log: on a slow link they may already be entering the next
  // set, and the response must not snap their field back to the set that was just logged.
  const editedSinceTap = useRef(false);

  const parsed = useMemo(() => parseDraft(exercise.modalitySnapshot, draft), [exercise.modalitySnapshot, draft]);
  const store = useContext(LogActionContext);
  const [owner] = useState(() => Symbol("entry-row"));

  // Client-side messages appear only for fields the lifter has touched (an empty entry row is not an error).
  const clientErrors: Partial<Record<DraftField, string>> = {};
  if (!parsed.ok) {
    for (const [field, message] of Object.entries(parsed.errors) as [DraftField, string][]) {
      if (touched.has(field)) clientErrors[field] = message;
    }
  }

  function onChange(field: DraftEditField, value: string) {
    firstTouchAt.current ??= Date.now();
    edited.current = true;
    setUntouched(false);
    editedSinceTap.current = true;
    setServerErrors({});
    setFormError(null);
    if (TEXT_FIELDS.has(field)) setTouched((previous) => new Set(previous).add(field as DraftField));
    dispatch({ type: "edit", field, value });
  }

  // No submit button (the bar logs), so Enter in any input is handled here: a valid draft logs, an invalid one shows
  // every message (Spec 06.4 D2). preventDefault also stops a one-field form's implicit submission.
  function onKeyDown(event: KeyboardEvent<HTMLFormElement>) {
    // Spec 17.7: only a text field logs on Enter. Units and set type are radios now (a radio is an input too), and
    // Segmented stops their Enter from submitting.
    if (event.key !== "Enter" || !(event.target instanceof HTMLInputElement) || event.target.type !== "text") return;
    event.preventDefault();
    // A held Enter logs once (minor 429, code review): its repeats would pass the 600 ms double-tap window and log the
    // re-seeded draft again.
    if (event.repeat) return;
    if (parsed.ok) {
      void log();
      return;
    }
    const invalid = Object.keys(parsed.errors) as DraftField[];
    setTouched((previous) => new Set([...previous, ...invalid]));
  }

  async function log() {
    const repeatTap = !editedSinceTap.current && Date.now() - lastLoggedAt.current < DOUBLE_TAP_MS;
    if (inFlight.current || !parsed.ok || repeatTap) return;
    inFlight.current = true;
    setServerErrors({});
    setFormError(null);
    const msToLog = firstTouchAt.current === null ? 0 : Date.now() - firstTouchAt.current;
    const wasExtra = nextPlanned(plannedSets, count).kind === "extra";
    editedSinceTap.current = false;
    try {
      let set: SetEntry;
      try {
        set = await create.mutateAsync({
          workoutExerciseId: exercise.id,
          body: { ...parsed.body, isComplete: true, clientGeneratedId: draft.attemptKey },
          modality: exercise.modalitySnapshot,
          msToLog,
          edited: edited.current,
        });
      } catch (error) {
        reportUnexpected("create-set", error);
        const action = resolveFailure("create-set", error);
        if (action.type === "gone") {
          onGone(action.reason);
        } else if (action.type === "fields") {
          const { matched, unmatched } = splitSetFieldErrors(action.fieldErrors);
          setServerErrors(matched);
          if (unmatched.length > 0 || Object.keys(matched).length === 0) {
            setFormError({ text: unmatched[0] ?? "Couldn't log set — check the values and try again" });
          }
        } else {
          setFormError({ text: action.type === "retry" ? action.text : "Couldn't log set — try again" });
        }
        return;
      }
      // The set is saved: nothing from here on is a failed log (refactor 2 F §2.1). A fault in the row's own steps is
      // reported and `onLogged` still runs (minor 1332, refactor 2 PR 3b §4.4).
      const typedSinceTap = editedSinceTap.current;
      try {
        lastLoggedAt.current = Date.now();
        setLogCount((n) => n + 1);
        setAnnouncement(`Set ${set.setNumber} logged`);
        if (typedSinceTap) {
          // The next set is already being entered: keep it, and give it a fresh attempt key.
          dispatch({ type: "rekey" });
        } else {
          dispatch({ type: "logged", set, plannedSets, sets: exercise.sets });
          setTouched(new Set());
          firstTouchAt.current = null;
          edited.current = false;
          setUntouched(true);
          drafts.clear();
        }
        setSeededFor(seedKeyOf(count + 1, set)); // this row's own log: the prop will catch up, and must not re-seed
      } catch (error) {
        reportError(error, { source: "workouts", op: "after-log" });
      }
      try {
        onLogged?.({ exerciseId: exercise.id, set, advance: !typedSinceTap, wasExtra, value: label.replace(/^Log /, "") }); // last (§6.5)
      } catch (error) {
        reportError(error, { source: "workouts", op: "after-log" });
      }
    } finally {
      inFlight.current = false;
    }
  }

  // Spec 17.1 D11: publish this row's action to the bar. `run` is stable and always calls the latest `log`.
  const logRef = useRef(log);
  useLayoutEffect(() => {
    logRef.current = log;
  });
  const run = useCallback(() => void logRef.current(), []);
  const label = logLabel(exercise.modalitySnapshot, draft, unitPreference);
  const ariaLabel = `${label} for ${exercise.exerciseNameSnapshot}`;
  const busy = create.isPending;
  const next = nextPlanned(plannedSets, count);
  const target = next.kind === "planned" ? setTarget(next.row, exercise.modalitySnapshot) : null;
  useEffect(() => {
    store?.publish({ owner, label, ariaLabel, disabled: !parsed.ok, busy, run });
  }, [store, owner, label, ariaLabel, parsed.ok, busy, run]);
  useEffect(() => () => store?.withdraw(owner), [store, owner]);
  // Spec 17.5 AC14: a tap on Undo ends this row's own double-tap window, so a Log tap right after it logs.
  const restoreDone = useRef(onRestoreDone);
  useLayoutEffect(() => {
    restoreDone.current = onRestoreDone;
  });
  const headRef = useRef<HTMLDivElement>(null);
  const nameRef = useRef<HTMLParagraphElement>(null);
  const slotRef = useRef<HTMLDivElement>(null);
  const slotPlacement = useRestSlotPlacement(headRef, nameRef, slotRef, !docked);
  useLayoutEffect(() => {
    if (restoredToken === null) return;
    lastLoggedAt.current = Number.NEGATIVE_INFINITY;
    restoreDone.current?.(restoredToken);
  }, [restoredToken]);

  // Spec 17.8 AC10: always mounted at the figure's size, so a rest starting or ending never moves the steppers. Spec 17.14
  // AC7: one instance, beside the name while they share a line, else at the right end of the first measure's label
  // line, so large text leaves no blank band under the name.
  const restSlot = (
    <div className={styles.restSlot} data-rest-slot ref={slotRef}>
      <RestReadout workoutId={exercise.workoutId} />
    </div>
  );

  return (
    <form className={styles.row} data-set-type={draft.setType} {...(docked ? { "data-dock-form": form } : {})} onSubmit={(event) => event.preventDefault()} onKeyDown={onKeyDown} noValidate aria-label={`Log a set of ${exercise.exerciseNameSnapshot}`}>
      {/* Spec 17.8 AC5 (D8): the card's heading scrolls away, so the panel names its exercise; the form's aria-label
          already does for a screen reader. Then the set and, when planned, its target. */}
      <div className={styles.labelRow}>
        <div className={styles.labelHead} ref={headRef} data-panel-head="">
          <p className={styles.exerciseName} aria-hidden="true" ref={nameRef} data-panel-name="">
            {exercise.exerciseNameSnapshot}
          </p>
          {slotPlacement === "head" ? restSlot : null}
        </div>
        <p className={styles.setLine}>
          <span>{setLabel(plannedSets, count, draft.setType)}</span>
          {target !== null ? <span> · target {target}</span> : null}
        </p>
      </div>
      <SetFields
        variant="entry"
        exerciseName={exercise.exerciseNameSnapshot}
        modality={exercise.modalitySnapshot}
        draft={draft}
        errors={{ ...clientErrors, ...serverErrors }}
        onChange={onChange}
        idPrefix={idPrefix}
        logCount={logCount}
        restSlot={slotPlacement === "measure" ? restSlot : undefined}
        {...(docked ? { layout: "row" as const } : {})}
      />
      {formError ? (
        <p className={styles.formError} role="alert">
          {formError.text}
        </p>
      ) : null}
      {logExtra ? (
        <Button variant="secondary" block disabled={!parsed.ok} aria-busy={busy || undefined} onClick={run}>
          Log extra set
        </Button>
      ) : null}
      <p className={styles.visuallyHidden} role="status">
        {announcement}
      </p>
    </form>
  );
}
