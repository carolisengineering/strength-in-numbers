import { useRef, useState, type FormEvent } from "react";
import type { Modality, SetEntry } from "@sin/core";

import { Sheet } from "../../ui/Sheet";
import { EditSetForm } from "./edit/EditSetForm";
import { useScreenMode } from "./screenMode";
import { reportUnexpected } from "./reportUnexpected";
import { resolveFailure, type GoneReason } from "./sessionErrors";
import { SetFields } from "./SetFields";
import { SetSheetActions } from "./SetSheetActions";
import { diffForPatch, draftForEdit, unitDefaultsFor } from "./setDraft";
import { useSetSheetForm } from "./useSetSheetForm";
import { useDeleteSet, useUpdateSet } from "./useWorkoutMutations";
import styles from "./SetEditSheet.module.css";
import { sheetError } from "../../ui/SheetActions";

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

// The live sheet only PATCHes, so its draft's key is never sent, and it never calls `crypto.randomUUID` (missing on a
// non-secure origin).
const LIVE_SHEET_KEY = (): string => "edit";

function EditForm({
  set,
  modality,
  exerciseName,
  unitPreference,
  onClose,
  onGone,
}: Omit<SetEditSheetProps, "adding"> & { set: SetEntry }) {
  const update = useUpdateSet();
  const del = useDeleteSet();
  const { draft, errors, onChange, formError, setFormError, applyServerErrors, confirm, formId, parsed } = useSetSheetForm({
    initialDraft: () => draftForEdit(set, unitDefaultsFor(unitPreference, modality)),
    newKey: LIVE_SHEET_KEY,
    modality,
  });
  const inFlight = useRef(false);

  function failed(op: "update-set" | "delete-set", error: unknown) {
    reportUnexpected(op, error);
    const action = resolveFailure(op, error);
    if (action.type === "gone") {
      onClose();
      onGone(action.reason);
    } else if (action.type === "fields") {
      applyServerErrors(action.fieldErrors, "Couldn't save the set — check the values and try again");
    } else if (action.type === "retry") {
      setFormError(sheetError(action.text));
    }
    // No `ok` branch: `useDeleteSet` already turns a 404 into success, so it never reaches here.
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (confirm.confirming || inFlight.current || !parsed.ok) return; // Enter in a field while the confirm is up saves nothing
    const patch = diffForPatch(set, parsed.body);
    if (patch === null) {
      onClose(); // nothing changed: no request
      return;
    }
    inFlight.current = true;
    setFormError(null);
    try {
      await update.mutateAsync({ id: set.id, body: patch, modality });
      onClose();
    } catch (error) {
      failed("update-set", error);
    } finally {
      inFlight.current = false;
    }
  }

  async function remove() {
    if (inFlight.current) return;
    inFlight.current = true;
    setFormError(null);
    try {
      await del.mutateAsync({ id: set.id, modality });
      onClose();
    } catch (error) {
      confirm.failed();
      failed("delete-set", error);
    } finally {
      inFlight.current = false;
    }
  }

  return (
    <form id={formId} className={styles.form} onSubmit={(event) => void save(event)} noValidate>
      <SetFields modality={modality} exerciseName={exerciseName} draft={draft} errors={errors} onChange={onChange} idPrefix={`edit-${set.id}`} />
      <SetSheetActions
        formId={formId}
        confirm={confirm}
        deletes={{ set, modality }}
        primaryLabel="Save"
        saving={update.isPending}
        deleting={del.isPending}
        canSave={parsed.ok}
        onDelete={() => void remove()}
        formError={formError}
      />
    </form>
  );
}
