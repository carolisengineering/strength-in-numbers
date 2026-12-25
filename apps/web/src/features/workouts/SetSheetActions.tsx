import { useEffect, useId, useRef } from "react";
import type { Modality, SetEntry } from "@sin/core";

import { Button } from "../../ui/Button";
import { SheetActions, type SheetError } from "../../ui/SheetActions";
import { formatSet } from "./format";
import styles from "./SetEditSheet.module.css";
import type { DeleteConfirm } from "./useDeleteConfirm";

export interface SetSheetActionsProps {
  /** The set form's id; the row's primary submits it. */
  formId: string;
  confirm: DeleteConfirm;
  /**
   * The set Delete set removes and its type, for the confirm's question ("Delete set 3? 47.5 kg × 6 will be removed.");
   * `null` in add mode (no Delete set). Minor 433: the row writes the sentence, so both sheets say it the same way.
   */
  deletes: { readonly set: SetEntry; readonly modality: Modality } | null;
  /** "Save", or "Add set" in add mode. */
  primaryLabel: string;
  saving: boolean;
  deleting: boolean;
  /** The draft parses. */
  canSave: boolean;
  onDelete(): void;
  formError: SheetError | null;
}

/**
 * Spec 17.10 AC14, with Spec 17.5's confirm: the set sheets' row. Editing, it is Delete set, Cancel, Save. Asking, Keep
 * set takes Delete set's place (so a double tap keeps the set) and the confirm's Delete set takes Save's, with the
 * question as the row's status line. A save failure is the row's error (minor 496), so it shows however far the body is scrolled.
 */
/** Spec 17.5: Delete set's question, in the sheet's row and (Spec 17.9 AC25) in the dock's bar place. */
export function deleteQuestion(set: SetEntry, modality: Modality): string {
  return `Delete set ${set.setNumber}? ${formatSet(set, modality)} will be removed.`;
}

export function SetSheetActions({ formId, confirm, deletes, primaryLabel, saving, deleting, canSave, onDelete, formError }: SetSheetActionsProps) {
  const question = deletes === null ? null : deleteQuestion(deletes.set, deletes.modality);
  const questionId = useId();
  const asking = confirm.confirming && question !== null;
  const questionRef = useRef<HTMLSpanElement | null>(null);
  // Final review #1: a save failure sits above the question in the row's messages box, which scrolls on a short
  // frame; bring the question into view so the two buttons never show without it.
  useEffect(() => {
    // `?.` on the method: jsdom has no scrollIntoView, and tests that don't stub it render this too.
    if (asking) questionRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [asking]);
  if (asking) {
    return (
      <SheetActions
        error={formError}
        status={
          <span id={questionId} ref={questionRef} className={styles.question}>
            {question}
          </span>
        }
        danger={
          <Button variant="secondary" ref={confirm.keepRef} aria-describedby={questionId} disabled={deleting} onClick={confirm.keep}>
            Keep set
          </Button>
        }
        primary={
          <Button variant="danger" aria-describedby={questionId} busy={deleting} onClick={onDelete}>
            Delete set
          </Button>
        }
      />
    );
  }
  return (
    <SheetActions
      error={formError}
      danger={
        question !== null ? (
          <Button variant="danger" ref={confirm.askRef} disabled={saving || deleting} onClick={confirm.ask}>
            Delete set
          </Button>
        ) : undefined
      }
      primary={
        <Button type="submit" form={formId} busy={saving} disabled={!canSave || deleting}>
          {primaryLabel}
        </Button>
      }
    />
  );
}
