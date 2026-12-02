import { useId, useMemo, useReducer, useState } from "react";
import type { Modality } from "@sin/core";

import { sheetError, type SheetError } from "../../ui/SheetActions";
import type { DraftEditField } from "./SetFields";
import { createDraftReducer, parseDraft, splitSetFieldErrors, type DraftField, type SetDraft } from "./setDraft";
import { useDeleteConfirm, type DeleteConfirm } from "./useDeleteConfirm";

// The sheets dispatch only `edit`, which never mints a key: an add's key comes with its initial draft, one per opening.
const reduceDraft = createDraftReducer(() => crypto.randomUUID());

export interface SetSheetFormArgs {
  /** The draft this opening starts from, read once (the form is keyed per opening). */
  initialDraft: () => SetDraft;
  modality: Modality;
}

export interface SetSheetForm {
  draft: SetDraft;
  /** Every message is shown, not only touched fields: someone opening a set flagged "Needs data" came to fix it. */
  errors: Partial<Record<DraftField, string>>;
  onChange: (field: DraftEditField, value: string) => void;
  formError: SheetError | null;
  setFormError: (error: SheetError | null) => void;
  /** A 422: each known path on its field; the first unknown message, or `fallback` when nothing matched, on the form. */
  applyServerErrors: (fieldErrors: readonly { path: string; message: string }[], fallback: string) => void;
  confirm: DeleteConfirm;
  formId: string;
  parsed: ReturnType<typeof parseDraft>;
}

/**
 * The state the live and edit set sheets share (refactor PR 8a): the draft, the server's field messages, the form
 * error, the delete confirm and the form id. Each sheet keeps its own mutations, `inFlight` lock, failure table and
 * close path, so this names no live machinery (`shared.hygiene.test.ts`).
 */
export function useSetSheetForm({ initialDraft, modality }: SetSheetFormArgs): SetSheetForm {
  const [draft, dispatch] = useReducer(reduceDraft, undefined, initialDraft);
  const [serverErrors, setServerErrors] = useState<Partial<Record<DraftField, string>>>({});
  const [formError, setFormError] = useState<SheetError | null>(null);
  const confirm = useDeleteConfirm();
  const formId = useId();
  const parsed = useMemo(() => parseDraft(modality, draft), [modality, draft]);
  const errors: Partial<Record<DraftField, string>> = { ...(parsed.ok ? {} : parsed.errors), ...serverErrors };

  function onChange(field: DraftEditField, value: string) {
    setServerErrors({});
    setFormError(null);
    dispatch({ type: "edit", field, value });
  }

  function applyServerErrors(fieldErrors: readonly { path: string; message: string }[], fallback: string) {
    const { matched, unmatched } = splitSetFieldErrors(fieldErrors);
    setServerErrors(matched);
    if (unmatched.length > 0 || Object.keys(matched).length === 0) setFormError(sheetError(unmatched[0] ?? fallback));
  }

  return { draft, errors, onChange, formError, setFormError, applyServerErrors, confirm, formId, parsed };
}
