import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { ROUTINE_SECTIONS_MAX, type WorkoutDetail, type WorkoutExerciseDetail } from "@sin/core";
import { reportUnexpected } from "../reportUnexpected";
import { SECTION_COPY, changeTimerTitle, movedOut, movedTo, sectionAdded } from "./sectionCopy";
import { sectionPickerId } from "./SectionPicker";
import { checkSectionFields, sectionBody, type SectionValues, type UpdateSectionBody } from "./sectionFields";
import type { GroupTrigger } from "./timedGrouping";
import { decideTimerSave } from "./timerSave";
import type { GroupCause } from "./useTimedGrouping";
import type { SectionMutations } from "./sectionMutations";
import type { SectionSheetErrors } from "./SectionSheet";
import { resolveSectionFailure, type SectionFailureOp } from "./resolveSectionFailure";
import { sheetError } from "../../../ui/SheetActions";

export interface SectionBanner {
  tone: "warning" | "error";
  text: string;
  requestId?: string | null;
  retry?: () => void;
}

/** A screen's re-read of its workout. */
export interface SectionReread {
  /** What the screen holds after the read (absent or another workout = gone). */
  workout: WorkoutDetail | null | undefined;
  /** Read only when the workout is gone: true when this read got that from the server, not from an old answer (minor 1265). */
  landed: boolean;
}

/** What a screen injects (Spec 10.6 §6.3): its mutation set, lock, banner, status line, refetch and gone path. */
export interface SectionActionDeps {
  workout: WorkoutDetail;
  mutations: SectionMutations;
  /** The screen's structure lock: a write begun while another structure write is in flight is ignored (AC12). */
  structureLock: { current: boolean };
  setBanner(banner: SectionBanner | null): void;
  /** The screen's one polite status line. */
  announce(text: string): void;
  /** Re-read the workout, and say whether the read landed. */
  refetch(): Promise<SectionReread>;
  /**
   * `refetched` is true when the caller's own re-read landed and showed the workout gone, so the gone path doesn't read
   * again (minor 811); false when that read didn't land, so it does (minor 1265).
   */
  onGone(options?: { refetched?: boolean }): void;
  offlineText: string;
  /**
   * After a move: the screen reveals the remounted card and focuses its heading (§6.4) — once the card shows under
   * `sectionId`, never on a later unrelated change if the re-read failed (#157).
   */
  onMoved(exerciseId: string, sectionId: string | null): void;
  /**
   * Spec 10.7 AC22: the screen's `useTimedGrouping().couple`, run while this write still holds the lock — a fill
   * after a timer save that makes the section timed or changes its format, a join after a move into a section.
   */
  couple?(sectionId: string, trigger: GroupTrigger, cause: GroupCause): Promise<void>;
}

export interface SheetView {
  readonly session: number;
  readonly mode: "add" | "edit";
  readonly sectionId: string | null;
}

export interface SectionActions {
  /** The open sheet, or null. */
  sheet: SheetView | null;
  /** The sheet as last opened, kept after it closes so the dialog can close in place. */
  sheetView: SheetView | null;
  errors: SectionSheetErrors;
  busy: boolean;
  openAdd(): void;
  openEdit(sectionId: string): void;
  closeSheet(): void;
  submitSheet(values: SectionValues): Promise<void>;
  removeOpen: boolean;
  requestRemove(): void;
  cancelRemove(): void;
  confirmRemove(): Promise<void>;
  setExerciseSection(exercise: WorkoutExerciseDetail, sectionId: string | null): Promise<void>;
  addSectionRef: RefObject<HTMLButtonElement | null>;
  editRefFor(sectionId: string): (node: HTMLButtonElement | null) => void;
  removeRef(node: HTMLButtonElement | null): void;
  /** Spec 10.7 AC16: the "Change {name}'s timer?" confirm, open while a timer change that clears recorded data waits. */
  timerConfirm: { title: string } | null;
  confirmTimerChange(): Promise<void>;
  cancelTimerChange(): void;
  /** The sheet's Save button, where Cancel on the timer confirm returns focus. */
  saveRef(node: HTMLButtonElement | null): void;
}

type FocusTarget =
  | { kind: "add" }
  /** `wait`: the Edit button is about to render (a new section), so do not fall back to Add section meanwhile. */
  | { kind: "edit"; sectionId: string; wait?: boolean }
  | { kind: "remove" }
  /** After a failed move: the card's Section select (the browser moved focus off it while it was disabled). */
  | { kind: "select"; exerciseId: string }
  /** Spec 10.7 AC16: Cancel on the timer confirm returns to the sheet's Save. */
  | { kind: "save" }
  | null;

const NO_ERRORS: SectionSheetErrors = { name: null, notes: null, form: null, timer: null };

/**
 * Spec 10.6 §6.3 — the section controls' behavior, shared by the live and the edit screen. It owns the
 * sheet and confirm state, the double-tap guards, the failure table (`resolveSectionFailure`), the
 * announcements and the focus rule of AC6–AC8; everything screen-specific is injected.
 */
export function useSectionActions(deps: SectionActionDeps): SectionActions {
  const { workout, mutations, structureLock, setBanner, announce, refetch, onGone, offlineText, onMoved, couple } = deps;
  const [view, setView] = useState<(SheetView & { open: boolean }) | null>(null);
  const [errors, setErrors] = useState<SectionSheetErrors>(NO_ERRORS);
  const [removeOpen, setRemoveOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const sessionRef = useRef(0);
  // The workout as last rendered: a Try again tapped later reads it, not the render that failed.
  const latest = useRef(workout);
  useLayoutEffect(() => {
    latest.current = workout;
  });
  // The last sheet opening that was closed: a submit from that opening (a tap landing before the close commits) is ignored.
  const closedSessionRef = useRef(0);

  const addSectionRef = useRef<HTMLButtonElement | null>(null);
  const editNodes = useRef(new Map<string, HTMLButtonElement>());
  const editCallbacks = useRef(new Map<string, (node: HTMLButtonElement | null) => void>());
  const removeNode = useRef<HTMLButtonElement | null>(null);
  const saveNode = useRef<HTMLButtonElement | null>(null);
  // Spec 10.7 AC16: the body a confirmed "Change and clear" sends (and whether it then fills a group), and the confirm's title.
  const heldTimerChange = useRef<{ sectionId: string; body: UpdateSectionBody; fill: boolean } | null>(null);
  const [timerConfirm, setTimerConfirm] = useState<{ title: string } | null>(null);

  // jsdom's dialog shim does not restore focus, and after a remove the opener is gone: focus is explicit,
  // after the commit that closed the dialogs. A target that is still disabled (the write's busy state) waits.
  const pendingFocus = useRef<FocusTarget>(null);
  useEffect(() => {
    const target = pendingFocus.current;
    if (target === null) return;
    const node: HTMLButtonElement | HTMLSelectElement | null =
      target.kind === "add"
        ? addSectionRef.current
        : target.kind === "remove"
          ? removeNode.current
          : target.kind === "save"
            ? saveNode.current
          : target.kind === "select"
            ? (document.getElementById(sectionPickerId(target.exerciseId)) as HTMLSelectElement | null)
            : (editNodes.current.get(target.sectionId) ?? (target.wait ? null : addSectionRef.current));
    if (!node || node.disabled) return;
    pendingFocus.current = null;
    node.focus();
  });

  const editRefFor = useCallback((sectionId: string) => {
    let callback = editCallbacks.current.get(sectionId);
    if (!callback) {
      callback = (node) => {
        if (node) editNodes.current.set(sectionId, node);
        else editNodes.current.delete(sectionId);
      };
      editCallbacks.current.set(sectionId, callback);
    }
    return callback;
  }, []);
  const removeRef = useCallback((node: HTMLButtonElement | null) => {
    removeNode.current = node;
  }, []);
  const saveRef = useCallback((node: HTMLButtonElement | null) => {
    saveNode.current = node;
  }, []);

  const sheet = view !== null && view.open ? { session: view.session, mode: view.mode, sectionId: view.sectionId } : null;

  function open(mode: "add" | "edit", sectionId: string | null) {
    sessionRef.current += 1;
    setErrors(NO_ERRORS);
    setRemoveOpen(false);
    setView({ session: sessionRef.current, mode, sectionId, open: true });
  }

  function closeAll(focus: FocusTarget) {
    closedSessionRef.current = sessionRef.current;
    setView((v) => (v === null ? v : { ...v, open: false }));
    setRemoveOpen(false);
    setTimerConfirm(null);
    heldTimerChange.current = null;
    setErrors(NO_ERRORS);
    pendingFocus.current = focus;
  }

  /** Add section, unless it is disabled at the cap (a waiting target would steal focus once the cap lifts). */
  const addTarget = (): FocusTarget => (latest.current.sections.length >= ROUTINE_SECTIONS_MAX ? null : { kind: "add" });
  const openerOf = (s: SheetView | null): FocusTarget =>
    s?.mode === "edit" && s.sectionId !== null ? { kind: "edit", sectionId: s.sectionId } : addTarget();

  // #159: a refetch dropped the section whose Edit sheet is open (another device removed it), which would leave
  // Remove section a dead button: close, and say so. Not while this screen's own write is in flight — its own
  // remove drops the section before it settles — but checked again once that write ends (`submitting`).
  const openEditId = sheet?.mode === "edit" ? sheet.sectionId : null;
  useEffect(() => {
    if (openEditId === null || submittingRef.current) return;
    if (workout.sections.some((s) => s.id === openEditId)) return;
    closeAll(addTarget());
    setBanner({ tone: "warning", text: SECTION_COPY.sectionGone });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- closeAll / addTarget read refs; re-run only when these change
  }, [openEditId, workout.sections, submitting]);

  function begin(): boolean {
    if (structureLock.current || submittingRef.current) return false;
    structureLock.current = true;
    submittingRef.current = true;
    pendingFocus.current = null;
    setSubmitting(true);
    setBanner(null);
    // Minors 496, 502 (final review): a new write empties the sheet's failure, so the same words twice are heard twice.
    setErrors(NO_ERRORS);
    return true;
  }
  function end() {
    structureLock.current = false;
    submittingRef.current = false;
    setSubmitting(false);
  }

  /** The AC13 table. `inSheet`: the failure can show in the open sheet; `retry` re-runs the write. */
  async function fail(
    op: SectionFailureOp,
    error: unknown,
    ui: { inSheet: boolean; focus: FocusTarget; retry?: () => void; exerciseId?: string },
  ) {
    const failure = resolveSectionFailure(op, error, { offlineText });
    if (failure.report) reportUnexpected(op, error);
    const formOrBanner = (text: string) => {
      if (ui.inSheet) setErrors({ ...NO_ERRORS, form: sheetError(text) });
      else setBanner({ tone: "error", text });
    };
    switch (failure.type) {
      case "offline":
      case "rate-limited":
        formOrBanner(failure.text);
        return;
      case "limit":
        formOrBanner(failure.text);
        await refetch(); // AC13: the row's count refreshes, so Add section shows the cap
        return;
      case "result-exists":
        // Spec 10.7 AC18: another device logged times. Re-read, keep the sheet and what was typed; the next Save
        // decides again from the fresh section, so it asks first.
        await refetch();
        setErrors({ ...NO_ERRORS, form: sheetError(failure.text) });
        return;
      case "fields":
        if (ui.inSheet) {
          const timer = failure.timer ?? null;
          const unmatched = failure.name === null && failure.notes === null && timer === null;
          setErrors({ name: failure.name, notes: failure.notes, form: unmatched ? sheetError(SECTION_COPY.fieldsGeneric) : null, timer });
        } else {
          setBanner({ tone: "error", text: SECTION_COPY.fieldsGeneric });
        }
        return;
      case "missing": {
        const { workout: fresh, landed } = await refetch();
        if (!fresh || fresh.id !== workout.id) {
          closeAll(null);
          // Acts for this workout only because the await resumes before React draws the one the re-read brought (minor 1294).
          onGone({ refetched: landed });
          return;
        }
        // A move's 404 can also mean the exercise is gone: the refetch already shows that, and the section is not.
        if (ui.exerciseId !== undefined && !fresh.exercises.some((e) => e.id === ui.exerciseId)) return;
        closeAll(addTarget());
        setBanner({ tone: "warning", text: SECTION_COPY.sectionGone });
        return;
      }
      case "workout-gone":
        closeAll(null);
        onGone();
        return;
      case "done":
        // A remove whose section is already gone (a mutation set that lets the 404 through): what was asked is done.
        await refetch();
        closeAll(addTarget());
        announce(SECTION_COPY.removed);
        return;
      case "unconfirmed":
        // AC14: no blind retry of a create — show the lifter whether it exists first.
        await refetch();
        closeAll(addTarget());
        setBanner({ tone: "warning", text: failure.text, requestId: failure.requestId });
        return;
      case "retry":
        if (op === "update-section") {
          setErrors({ ...NO_ERRORS, form: sheetError(failure.text) }); // Save is the retry
          return;
        }
        closeAll(ui.focus);
        setBanner({
          tone: "error",
          text: failure.text,
          requestId: failure.requestId,
          ...(failure.offerRetry && ui.retry ? { retry: ui.retry } : {}),
        });
    }
  }

  async function submitSheet(values: SectionValues) {
    if (sheet === null || sheet.session <= closedSessionRef.current) return;
    const checked = checkSectionFields(values.name, values.notes);
    if (checked.name !== null || checked.notes !== null) {
      setErrors({ ...checked, form: null });
      return;
    }
    const stored = sheet.mode === "edit" ? workout.sections.find((s) => s.id === sheet.sectionId) : undefined;
    if (sheet.mode === "edit" && stored === undefined) {
      closeAll(addTarget());
      setBanner({ tone: "warning", text: SECTION_COPY.sectionGone });
      return;
    }
    const body = sectionBody(sheet.mode, values, stored);
    if (body === null) {
      closeAll(openerOf(sheet)); // nothing changed: no request
      return;
    }
    if (sheet.mode === "add") {
      if (!begin()) return;
      try {
        const created = await mutations.add(sectionBody("add", values));
        // At the cap Add section is disabled and cannot take focus: the new section's Edit does.
        const atCap = workout.sections.length + 1 >= ROUTINE_SECTIONS_MAX;
        closeAll(atCap ? { kind: "edit", sectionId: created.id, wait: true } : { kind: "add" });
        announce(sectionAdded(created.name));
      } catch (error) {
        await fail("add-section", error, { inSheet: true, focus: openerOf(sheet) });
      } finally {
        end();
      }
      return;
    }
    const update = body as UpdateSectionBody;
    // Spec 10.7 AC22: becoming timed, or another format, fills in a group; a number change or a removal never does.
    const next = values.timer;
    const fill = next !== undefined && next !== null && (stored!.timer === null || stored!.timer.format !== next.format);
    // Spec 10.7 AC16–AC17: a timer change that would clear what is recorded asks first and sends nothing yet.
    if (next !== undefined && decideTimerSave(stored!, next).kind === "confirm") {
      heldTimerChange.current = { sectionId: stored!.id, body: update, fill };
      setTimerConfirm({ title: changeTimerTitle(stored!.name) });
      return;
    }
    await saveSection(stored!.id, update, fill);
  }

  /** The edit sheet's write. `Timer saved` when the body changes the timer (AC15), `Section saved` otherwise. */
  async function saveSection(sectionId: string, body: UpdateSectionBody, fill: boolean) {
    const view = sheet;
    if (!begin()) return;
    try {
      await mutations.update(sectionId, body);
      closeAll(openerOf(view));
      announce("timer" in body ? SECTION_COPY.timerSaved : SECTION_COPY.saved);
      // The group is a second step on the re-read detail, still under this write's lock; its failure is its own banner.
      if (fill && couple) await couple(sectionId, "fill", "timer");
    } catch (error) {
      await fail("update-section", error, { inSheet: true, focus: openerOf(view) });
    } finally {
      setTimerConfirm(null);
      heldTimerChange.current = null;
      end();
    }
  }

  async function confirmTimerChange() {
    const held = heldTimerChange.current;
    if (held === null || sheet === null || sheet.session <= closedSessionRef.current) return;
    await saveSection(held.sectionId, { ...held.body, discardResult: true }, held.fill);
  }

  function cancelTimerChange() {
    if (submittingRef.current) return;
    heldTimerChange.current = null;
    setTimerConfirm(null);
    pendingFocus.current = { kind: "save" };
  }

  async function removeSection(sectionId: string) {
    if (!begin()) return;
    const exerciseCount = workout.exercises.filter((e) => e.sectionId === sectionId).length;
    try {
      await mutations.remove(sectionId, exerciseCount);
      closeAll(addTarget());
      announce(SECTION_COPY.removed);
    } catch (error) {
      setRemoveOpen(false);
      await fail("remove-section", error, {
        inSheet: true,
        focus: { kind: "edit", sectionId },
        retry: () => void removeSection(sectionId),
      });
    } finally {
      end();
    }
  }

  async function setExerciseSection(exercise: WorkoutExerciseDetail, sectionId: string | null) {
    if (sectionId === exercise.sectionId) return;
    await moveExercise(exercise.id, sectionId);
  }

  /** A move, read against the workout as last rendered (so a later Try again sees where the exercise is now). */
  async function moveExercise(exerciseId: string, sectionId: string | null) {
    const exercise = latest.current.exercises.find((e) => e.id === exerciseId);
    if (exercise === undefined || sectionId === exercise.sectionId) return;
    if (!begin()) return;
    try {
      await mutations.setSection(exercise.id, sectionId);
      const section = sectionId === null ? undefined : latest.current.sections.find((s) => s.id === sectionId);
      announce(section ? movedTo(exercise.exerciseNameSnapshot, section.name) : movedOut(exercise.exerciseNameSnapshot));
      onMoved(exercise.id, sectionId);
      // Spec 10.7 AC22: moved into a timed section, it may join (couple reads the timer from the re-read detail).
      if (sectionId !== null && couple) await couple(sectionId, { join: exercise.id }, "moved");
    } catch (error) {
      await fail("set-section", error, { inSheet: false, focus: null, exerciseId, retry: () => void moveExercise(exerciseId, sectionId) });
      if (pendingFocus.current === null) pendingFocus.current = { kind: "select", exerciseId };
    } finally {
      end();
    }
  }

  return {
    sheet,
    sheetView: view === null ? null : { session: view.session, mode: view.mode, sectionId: view.sectionId },
    errors,
    busy: submitting || mutations.pending,
    openAdd: () => open("add", null),
    openEdit: (sectionId) => open("edit", sectionId),
    closeSheet: () => closeAll(openerOf(sheet)),
    submitSheet,
    removeOpen,
    requestRemove: () => setRemoveOpen(true),
    cancelRemove: () => {
      setRemoveOpen(false);
      pendingFocus.current = { kind: "remove" };
    },
    confirmRemove: async () => {
      if (sheet?.mode !== "edit" || sheet.sectionId === null) return;
      await removeSection(sheet.sectionId);
    },
    setExerciseSection,
    addSectionRef,
    editRefFor,
    removeRef,
    timerConfirm,
    confirmTimerChange,
    cancelTimerChange,
    saveRef,
  };
}
