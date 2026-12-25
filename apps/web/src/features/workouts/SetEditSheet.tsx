import { useState } from "react";
import type { Modality, SetEntry } from "@sin/core";

import { Sheet } from "../../ui/Sheet";
import { EditSetForm } from "./edit/EditSetForm";
import { useScreenMode } from "./screenMode";
import type { GoneReason } from "./sessionErrors";
import { SetFields } from "./SetFields";
import { SetSheetActions } from "./SetSheetActions";
import { useLiveSetEdit } from "./useLiveSetEdit";
import styles from "./SetEditSheet.module.css";

export interface SetEditSheetProps {
  /** The set being edited, or `null` while the sheet is closed. */
  set: SetEntry | null;
  modality: Modality;
  exerciseName: string;
  unitPreference: "kg" | "lb";
  onClose: () => void;
  /** The workout is gone or finished elsewhere (§5.8 gone path); `reason` feeds `workout_conflict`. */
  onGone: (reason: GoneReason) => void;
  /** Spec 18.0 AC8 (edit mode only): open in add mode for this exercise; `session` keys each opening. */
  adding?: { readonly session: number; readonly workoutExerciseId: string; readonly sets: readonly SetEntry[] } | null;
}

/**
 * Edit or delete a logged set in a `<Sheet>` (Spec 06.1 §5.5, D8): the same `SetFields` as the entry
 * row, prefilled from the stored set. Editing never offers "un-complete": a logged set is complete,
 * and the only way to remove a mistaken one is Delete. On the edit screen (Spec 18.0) the body is the
 * pessimistic `EditSetForm`, which also adds a set; live, `adding` is ignored.
 */
export function SetEditSheet({ set, adding = null, ...rest }: SetEditSheetProps) {
  const mode = useScreenMode();
  const add = mode.kind === "edit" && set === null ? adding : null;
  // The edit screen's writes are pessimistic: while one is in flight Cancel, Close and Escape wait (DM-12, minor 494),
  // so a slip right after Save can't hide a failure. The live sheet's writes resolve at once through the outbox.
  const [busy, setBusy] = useState(false);
  return (
    <Sheet
      open={set !== null || add !== null}
      title={set ? `Set ${set.setNumber} · ${rest.exerciseName}` : add ? `New set · ${rest.exerciseName}` : "Edit set"}
      onClose={rest.onClose}
      dismissible={!busy}
    >
      {/* Keyed by set id (or the opening) so each open starts from that set's values. */}
      {mode.kind === "edit" ? (
        set ? (
          <EditSetForm
            key={set.id}
            target={{ kind: "edit", set }}
            modality={rest.modality}
            exerciseName={rest.exerciseName}
            unitPreference={rest.unitPreference}
            onClose={rest.onClose}
            mode={mode}
            onBusyChange={setBusy}
          />
        ) : add ? (
          <EditSetForm
            key={`add-${add.session}`}
            target={{ kind: "add", workoutExerciseId: add.workoutExerciseId, sets: add.sets }}
            modality={rest.modality}
            exerciseName={rest.exerciseName}
            unitPreference={rest.unitPreference}
            onClose={rest.onClose}
            mode={mode}
            onBusyChange={setBusy}
          />
        ) : null
      ) : set ? (
        <EditForm key={set.id} set={set} {...rest} />
      ) : null}
    </Sheet>
  );
}

function EditForm({
  set,
  modality,
  exerciseName,
  unitPreference,
  onClose,
  onGone,
}: Omit<SetEditSheetProps, "adding"> & { set: SetEntry }) {
  const { draft, errors, onChange, formError, confirm, formId, parsed, save, remove, saving, deleting } = useLiveSetEdit({
    set,
    modality,
    unitPreference,
    onDone: onClose,
    onGone,
  });

  return (
    <form
      id={formId}
      className={styles.form}
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
      noValidate
    >
      <SetFields modality={modality} exerciseName={exerciseName} draft={draft} errors={errors} onChange={onChange} idPrefix={`edit-${set.id}`} />
      <SetSheetActions
        formId={formId}
        confirm={confirm}
        deletes={{ set, modality }}
        primaryLabel="Save"
        saving={saving}
        deleting={deleting}
        canSave={parsed.ok}
        onDelete={() => void remove()}
        formError={formError}
      />
    </form>
  );
}
