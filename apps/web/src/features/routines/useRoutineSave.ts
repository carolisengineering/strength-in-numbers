import { useEffect, useRef, useState, type Dispatch } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { LIMIT_MESSAGE, OFFLINE_SAVE, RATE_LIMITED, SAVE_FAILED } from "./messages";
import { reportRoutineUnexpected } from "./reportRoutine";
import { actions, type Draft, type DraftAction } from "./routineDraft";
import type { EditorStart, PreparedBody } from "./RoutineEditor";
import { classifyRoutineError, serverIssuesFor } from "./routineErrors";
import { forgetRoutine } from "./useRoutineMutations";
import {
  FORM_INVALID,
  NAME_TAKEN,
  toRoutineInput,
  type DraftIssue,
  type DraftValidation,
  type ModalityOf,
  type RoutineWriteInput,
} from "./validateDraft";

export interface RoutineSaveInput {
  draft: Draft;
  validation: DraftValidation;
  dispatch: Dispatch<DraftAction>;
  /** Set for an edit: a save 404 forgets this routine when the editor unmounts. */
  routineId: string | null;
  /** `initial.prepareBody`: awaited before the write (an import creates its pending exercises here). */
  prepare: EditorStart["prepareBody"];
  /** The routine write, built by the editor (an import's create carries its one-off flag there, not here). */
  write: (body: RoutineWriteInput) => Promise<{ id: string }>;
  /**
   * The `isPending` of the mutation(s) `write` calls, and nothing else: Save reopens and the form unlocks on it, so a
   * `write` it doesn't track would unlock the form while the request is out (minor 1019).
   */
  writing: boolean;
  /** After a write that landed while the editor is still mounted: disarm the leave guard and navigate. */
  onSaved: (saved: { id: string }) => void;
  /**
   * Called only when `onSaved` threw after a landed write: leave for the saved routine's page. Save stays latched
   * (minor 1155). It promises the page, not a tidy history: it replaces the current entry, so an import's earlier
   * entries stay behind it (one Back returns into the import), and if `onSaved` had already moved the router before it
   * threw, the router moves once more, to the same page (minors 1299, 1300).
   */
  onSavedFallback: (saved: { id: string }) => void;
  /** The exercise's type now, for the body's rows (the editor's own lookup, minor 1020). */
  modalityOf: ModalityOf;
}

/**
 * The routine editor's Save (refactor PR 15): the state only it uses, the effects that keep it, and the mapping of
 * every failure onto the form (Spec 10.0 AC31–AC34, Spec 10.4 AC31). The editor attaches `nameInput` to its Name
 * input: after a taken name, focus goes there once the form unlocks.
 *
 * After the editor unmounts, a failed save is shown nowhere: only a `404` acts, by forgetting the routine (minor 1016).
 * The leave guard is what keeps a lifter from leaving unsaved changes (minor 1158, owner call 2026-12-09).
 */
export function useRoutineSave({ draft, validation, dispatch, routineId, prepare, write, writing, onSaved, onSavedFallback, modalityOf }: RoutineSaveInput) {
  const queryClient = useQueryClient();
  const [attempted, setAttempted] = useState(false);
  const [gone, setGone] = useState(false);
  const [formError, setFormError] = useState<{ text: string; requestId: string | null } | null>(null);
  /** Server-side name conflict, kept while the name is unchanged. */
  const [takenName, setTakenName] = useState<string | null>(null);
  /** Field issues from a 422, valid only for the exact draft that was sent (they vanish on the next edit). */
  const [serverIssues, setServerIssues] = useState<{ draft: Draft; issues: DraftIssue[] } | null>(null);
  const inFlight = useRef(false);
  /** False once the editor unmounts: a save that lands after the lifter left must not move them. */
  const mounted = useRef(true);
  /** Cache cleanup for a routine the server says is gone — run on unmount, so this editor's own lookup
   * does not refetch and replace the draft (and its notice) while the lifter is still reading it. */
  const gonePending = useRef<(() => void) | null>(null);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      gonePending.current?.();
    };
  }, []);
  const nameInput = useRef<HTMLInputElement | null>(null);

  const showErrors = draft.dirty || attempted;
  const issues: DraftIssue[] = [
    ...(showErrors ? validation.issues : []),
    ...(serverIssues?.draft === draft ? serverIssues.issues : []),
    ...(takenName !== null && takenName === draft.name ? [{ scope: "name" as const, message: NAME_TAKEN }] : []),
  ];
  const [saved, setSaved] = useState(false);
  /** Spec 10.4 AC31: `initial.prepareBody` is running (an import creating its exercises): Save is busy, the form locked. */
  const [preparing, setPreparing] = useState(false);
  /** Aborted when the editor unmounts, so a discarded Save stops between `prepareBody`'s steps. */
  const prepareAbort = useRef(new AbortController());
  useEffect(() => {
    // A fresh controller per mount: StrictMode's dev re-mount must not leave Save with an aborted signal.
    const controller = new AbortController();
    prepareAbort.current = controller;
    return () => controller.abort();
  }, []);
  const saving = writing || saved || preparing;
  const [focusName, setFocusName] = useState(false);
  useEffect(() => {
    if (!focusName || saving) return;
    setFocusName(false);
    nameInput.current?.focus();
  }, [focusName, saving]);
  const canSave = validation.ok && !saving && !gone;

  async function save() {
    setAttempted(true);
    if (!validation.ok || gone || inFlight.current) return;
    inFlight.current = true;
    const sent = draft;
    let body = toRoutineInput(sent, { modalityOf });
    const keys = sent.items.map((i) => i.key);
    setFormError(null);
    setServerIssues(null);
    let landed: { id: string };
    try {
      if (prepare) {
        setPreparing(true);
        let prepared: PreparedBody;
        try {
          prepared = await prepare(body, sent, prepareAbort.current.signal);
        } finally {
          if (mounted.current) setPreparing(false);
        }
        // Discarded while the exercises were being created: write no routine (what was created stays, Spec 10.4 D5).
        if (!mounted.current) {
          inFlight.current = false;
          return;
        }
        if (!prepared.ok) {
          inFlight.current = false;
          setFormError({ text: prepared.message, requestId: prepared.requestId });
          return;
        }
        body = prepared.body;
      }
      landed = await write(body);
      // The latch stays closed: until the editor unmounts, a late second tap must not send a second write.
      setSaved(true);
    } catch (caught) {
      inFlight.current = false; // only a failure reopens Save
      reportRoutineUnexpected("save-routine", caught);
      const failure = classifyRoutineError(caught);
      switch (failure.kind) {
        case "name-taken":
          setTakenName(sent.name);
          setFocusName(true); // after the form unlocks: a disabled input cannot take focus
          break;
        case "limit":
          setFormError({ text: LIMIT_MESSAGE, requestId: null });
          break;
        case "retired":
          dispatch(actions.markRetired(failure.retiredIndexes.flatMap((i) => (keys[i] === undefined ? [] : [keys[i]!]))));
          break;
        case "validation": {
          const { issues: mapped, unmatched } = serverIssuesFor(failure.fieldErrors, sent);
          setServerIssues({ draft: sent, issues: mapped });
          if (unmatched) setFormError({ text: FORM_INVALID, requestId: failure.requestId });
          break;
        }
        case "not-found":
          setGone(true);
          // Deleted elsewhere: forget it, so no list or preview offers it again (the editor shows the notice).
          if (routineId !== null) {
            const goneId = routineId;
            // Minor 1016: after an unmount nothing would run `gonePending`, and no editor is left to refetch.
            if (!mounted.current) forgetRoutine(queryClient, goneId);
            else gonePending.current = () => forgetRoutine(queryClient, goneId);
          }
          break;
        case "rate-limited":
          setFormError({ text: RATE_LIMITED, requestId: null });
          break;
        case "network":
          setFormError({ text: OFFLINE_SAVE, requestId: null });
          break;
        default:
          setFormError({ text: SAVE_FAILED, requestId: failure.requestId });
      }
      return;
    }
    // A save that lands after the lifter left never navigates (and never disarms a guard that is already gone).
    if (!mounted.current) return;
    // Minor 1015: the routine is written, so a throw here is a bug to report, never a save failure. Save stays
    // latched: a second tap would write a second routine (minor 1155: then leave for the routine's page, still latched).
    try {
      onSaved(landed);
    } catch (thrown) {
      reportRoutineUnexpected("after-save", thrown);
      try {
        onSavedFallback(landed);
      } catch (again) {
        reportRoutineUnexpected("after-save", again);
      }
    }
  }

  return { save, saving, canSave, attempted, issues, formError, gone, nameInput };
}
