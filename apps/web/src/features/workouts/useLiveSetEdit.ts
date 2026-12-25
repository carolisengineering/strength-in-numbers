import { useRef } from "react";
import type { Modality, SetEntry } from "@sin/core";

import { sheetError } from "../../ui/SheetActions";
import { reportUnexpected } from "./reportUnexpected";
import { resolveFailure, type GoneReason } from "./sessionErrors";
import { diffForPatch, draftForEdit, unitDefaultsFor } from "./setDraft";
import { useSetSheetForm, type SetSheetForm } from "./useSetSheetForm";
import { useDeleteSet, useUpdateSet } from "./useWorkoutMutations";

export interface LiveSetEditArgs {
  set: SetEntry;
  modality: Modality;
  unitPreference: "kg" | "lb";
  /** The edit is over: saved, deleted, nothing changed, or the workout is gone (called before `onGone`). */
  onDone: () => void;
  /** The workout is gone or finished elsewhere (§5.8 gone path); `reason` feeds `workout_conflict`. */
  onGone: (reason: GoneReason) => void;
}

export type LiveSetEdit = SetSheetForm & {
  /** Saves the draft's changes as one `PATCH` (none when nothing changed); ignored while confirming or in flight. */
  save(): Promise<void>;
  remove(): Promise<void>;
  saving: boolean;
  deleting: boolean;
};

// The live edit only PATCHes, so its draft's key is never sent, and it never calls `crypto.randomUUID` (missing on a
// non-secure origin).
const LIVE_EDIT_KEY = (): string => "edit";

/**
 * Spec 06.1 §5.5, Spec 17.9 Phase B: a logged set's live edit, its save, delete and failures, shared by the sheet's
 * `EditForm` and the dock's `DockEditForm`. The writes are the outbox's `useUpdateSet` / `useDeleteSet`, so they resolve
 * at once offline.
 */
export function useLiveSetEdit({ set, modality, unitPreference, onDone, onGone }: LiveSetEditArgs): LiveSetEdit {
  const update = useUpdateSet();
  const del = useDeleteSet();
  const form = useSetSheetForm({
    initialDraft: () => draftForEdit(set, unitDefaultsFor(unitPreference, modality)),
    newKey: LIVE_EDIT_KEY,
    modality,
  });
  const { confirm, parsed, setFormError, applyServerErrors } = form;
  const inFlight = useRef(false);

  function failed(op: "update-set" | "delete-set", error: unknown) {
    reportUnexpected(op, error);
    const action = resolveFailure(op, error);
    if (action.type === "gone") {
      onDone();
      onGone(action.reason);
    } else if (action.type === "fields") {
      applyServerErrors(action.fieldErrors, "Couldn't save the set — check the values and try again");
    } else if (action.type === "retry") {
      setFormError(sheetError(action.text));
    }
    // No `ok` branch: `useDeleteSet` already turns a 404 into success, so it never reaches here.
  }

  async function save() {
    if (confirm.confirming || inFlight.current || !parsed.ok) return; // Enter in a field while the confirm is up saves nothing
    const patch = diffForPatch(set, parsed.body);
    if (patch === null) {
      onDone(); // nothing changed: no request
      return;
    }
    inFlight.current = true;
    setFormError(null);
    try {
      await update.mutateAsync({ id: set.id, body: patch, modality });
      onDone();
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
      onDone();
    } catch (error) {
      confirm.failed();
      failed("delete-set", error);
    } finally {
      inFlight.current = false;
    }
  }

  return { ...form, save, remove, saving: update.isPending, deleting: del.isPending };
}
