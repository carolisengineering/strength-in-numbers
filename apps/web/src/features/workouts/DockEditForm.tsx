import { useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import type { SetEntry, WorkoutExerciseDetail } from "@sin/core";

import { Button } from "../../ui/Button";
import { DockEditContext } from "./dockEdit";
import { setListed } from "./undoOffer";
import { deleteQuestion } from "./SetSheetActions";
import styles from "./EntryRow.module.css";
import { formatSet } from "./format";
import { actionLabel, LogActionContext } from "./logAction";
import { RestReadout } from "./RestReadout";
import type { GoneReason } from "./sessionErrors";
import { SetFields } from "./SetFields";
import type { SetDraft } from "./setDraft";
import { useLiveSetEdit } from "./useLiveSetEdit";

/** The draft's value fields: what "changed" means for a tap on another row (AC24). */
const VALUE_FIELDS = ["weight", "weightUnit", "reps", "distance", "distanceUnit", "minutes", "seconds", "calories", "rpe", "setType"] as const satisfies readonly (keyof SetDraft)[];

const changed = (a: SetDraft, b: SetDraft) => VALUE_FIELDS.some((field) => a[field] !== b[field]);

export interface DockEditFormProps {
  set: SetEntry;
  exercise: WorkoutExerciseDetail;
  unitPreference: "kg" | "lb";
  form: "full" | "compact";
  onGone: (reason: GoneReason) => void;
}

/**
 * Spec 17.9 Phase B (AC21–AC24, §5.3): a logged set loaded into the dock in `EntryRow`'s place, with the panel's
 * layout and classes so the dock keeps its height. The bar's button saves it (published to the `logAction` store as
 * "Save …"), Cancel leads the panel's actions, and the save, delete and failures are the sheet's (`useLiveSetEdit`).
 * Keyed by the set's client key or id, so a queued set's key swap doesn't remount it.
 */
export function DockEditForm({ set, exercise, unitPreference, form, onGone }: DockEditFormProps) {
  const dock = useContext(DockEditContext);
  const logStore = useContext(LogActionContext);
  const modality = exercise.modalitySnapshot;
  const name = exercise.exerciseNameSnapshot;
  const idPrefix = useId();
  const rowKey = set.clientGeneratedId ?? set.id;

  // After a save, a delete or an unchanged Save, focus is on the bar's button (design call 7); a tap on it already is.
  // Only while this set's edit is still the open one (code review): a write that lands after the edit closed (the dock
  // fell back, another exercise was chosen) neither ends a newer edit nor leaves a focus request for a later render.
  const done = useCallback(() => {
    const editing = dock?.getSnapshot().editing;
    if (!dock || !editing || !setListed([editing.set], set)) return;
    dock.requestBarFocus();
    dock.end();
  }, [dock, set]);
  const edit = useLiveSetEdit({ set, modality, unitPreference, onDone: done, onGone });
  const { draft, errors, onChange, formError, parsed, save, saving, remove, deleting, confirm } = edit;

  // AC25: while Delete set asks, its confirm takes the bar's place (`DockBar`).
  // Published only when what it shows changes; its handlers read the latest form through refs, so a re-render of the
  // screen (which the publish itself causes) doesn't publish again.
  const { confirming, keepRef } = confirm;
  const question = deleteQuestion(set, modality);
  const handlers = useRef({ keep: confirm.keep, remove });
  useLayoutEffect(() => {
    handlers.current = { keep: confirm.keep, remove };
  });
  useEffect(() => {
    dock?.publishConfirm(
      confirming ? { question, deleting, keep: () => handlers.current.keep(), onDelete: () => void handlers.current.remove(), keepRef } : null,
    );
  }, [dock, confirming, question, deleting, keepRef]);
  useEffect(() => () => dock?.publishConfirm(null), [dock]);

  // AC24: a tap on another row switches only while the loaded values are unchanged.
  const [loaded] = useState(draft);
  const dirty = changed(draft, loaded);
  useEffect(() => {
    dock?.setDirty(dirty);
  }, [dock, dirty]);

  // §6.3: the bar's button is this form's Save while it is mounted; the owner check keeps a double tap one save (AC28).
  const [owner] = useState(() => Symbol("dock-edit"));
  const saveRef = useRef(save);
  useLayoutEffect(() => {
    saveRef.current = save;
  });
  const run = useCallback(() => void saveRef.current(), []);
  const label = actionLabel("Save", modality, draft, unitPreference);
  const ariaLabel = `${label}, set ${set.setNumber} of ${name}`;
  useEffect(() => {
    logStore?.publish({ owner, label, ariaLabel, disabled: !parsed.ok, busy: saving, run });
  }, [logStore, owner, label, ariaLabel, parsed.ok, saving, run]);
  useEffect(() => () => logStore?.withdraw(owner), [logStore, owner]);

  // Back to the opener (the row, or a failed row's Edit); a row redrawn since (its key swapped) by its key in the card;
  // with neither on screen (the card remounted), the bar's button, so focus never falls to the page (review minor).
  function cancel() {
    const editing = dock?.getSnapshot().editing ?? null;
    const from = editing?.from ?? null;
    const card = editing?.card ?? null;
    const target = from?.isConnected ? from : card?.isConnected ? card.querySelector<HTMLElement>(`[data-set-row="${CSS.escape(rowKey)}"]`) : null;
    if (target === null) dock?.requestBarFocus();
    dock?.end();
    target?.focus();
  }

  // As the new set's panel: only a text field saves on Enter, and a held Enter's repeats are ignored (minor 429).
  function onKeyDown(event: KeyboardEvent<HTMLFormElement>) {
    if (event.key !== "Enter" || !(event.target instanceof HTMLInputElement) || event.target.type !== "text") return;
    event.preventDefault();
    if (event.repeat) return;
    void save();
  }

  return (
    <form
      className={styles.row}
      data-set-type={draft.setType}
      data-dock-form={form}
      onSubmit={(event) => event.preventDefault()}
      onKeyDown={onKeyDown}
      noValidate
      aria-label={`Edit set ${set.setNumber} of ${name}`}
    >
      <div className={styles.labelRow}>
        <div className={styles.labelHead} data-panel-head="">
          <p className={styles.exerciseName} aria-hidden="true" data-panel-name="">
            Editing set {set.setNumber} · {name}
          </p>
          {/* Always mounted, as in the new set's panel, so loading an edit never changes the dock's height. */}
          <div className={styles.restSlot} data-rest-slot>
            <RestReadout workoutId={exercise.workoutId} />
          </div>
        </div>
        {form === "full" ? <p className={styles.setLine}>Was {formatSet(set, modality)}</p> : null}
      </div>
      <SetFields
        variant="entry"
        layout="row"
        exerciseName={name}
        modality={modality}
        draft={draft}
        errors={errors}
        onChange={onChange}
        idPrefix={idPrefix}
        logCount={0}
        moreExtra={
          <Button variant="danger" ref={confirm.askRef} disabled={saving || deleting} onClick={confirm.ask}>
            Delete set
          </Button>
        }
        leading={
          <Button variant="secondary" disabled={saving || deleting} onClick={cancel}>
            Cancel
          </Button>
        }
      />
      {formError ? (
        <p className={styles.formError} role="alert">
          {formError.text}
        </p>
      ) : null}
    </form>
  );
}
