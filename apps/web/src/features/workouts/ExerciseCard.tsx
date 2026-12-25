import { useContext, useId, useState } from "react";
import type { SetEntry, WorkoutExerciseDetail, WorkoutSection } from "@sin/core";

import { Button } from "../../ui/Button";
import selectedRow from "../../ui/selectedRow.module.css";
import { CheckIcon, PencilIcon } from "../../ui/icons";
import { MODALITY_LABELS } from "../catalog/labels";
import { LinkToggle } from "../routines/LinkToggle";
import { DockEditContext, useDockEditing } from "./dockEdit";
import { EntryRow, type DraftRestore, type LoggedEvent } from "./EntryRow";
import { EditNoteSheet } from "./edit/EditNoteSheet";
import { useLiveCard } from "./liveCard";
import { NoteSheet } from "./NoteSheet";
import { useScreenMode } from "./screenMode";
import type { RowSync } from "./outbox/project";
import { collapsedSync, type CollapsedSummary } from "./summaryLine";
import { SectionPicker } from "./sections/SectionPicker";
import { SetEditSheet } from "./SetEditSheet";
import { useSetExerciseNote } from "./useWorkoutMutations";
import type { SectionSegment } from "./sectionSegments";
import styles from "./ExerciseCard.module.css";
import { setListed } from "./undoOffer";
import { SetText, WarmupMark } from "./WarmupMark";
import { useReportOpen } from "./useReportOpen";
import { useSheetSession } from "../../ui/useSheetSession";

export interface ExerciseCardProps {
  exercise: WorkoutExerciseDetail;
  isFirst: boolean;
  isLast: boolean;
  /** An exercise-structure write (or its refetch) is in flight: every structure control waits. */
  structureBusy: boolean;
  /** Spec 10.8 AC8: Move up / Move down wait only for the screen's own structure writes, not for a regroup that is saving. Defaults to `structureBusy`. */
  moveBusy?: boolean;
  onMove: (direction: "up" | "down") => void;
  onRemove: () => void;
  /** Weight and distance units default from the profile (D26). */
  unitPreference: "kg" | "lb";
  /** Spec 10.1 AC16: the routine's targets for this exercise; `""` when none. */
  targetLine?: string;
  /** Spec 10.1 AC17: the card's name when it sits in a superset run; `null` names it by its heading. */
  accessibleName?: string | null;
  /** Spec 10.3: why a Move button is disabled at a section edge; only passed for headed segments. */
  moveReasons?: { up: string | null; down: string | null };
  /** Spec 17.1 AC11: the heading takes focus when the lifter makes this card current. */
  headingRef?: (node: HTMLHeadingElement | null) => void;
  /** Spec 17.1 §6.5: the entry panel's successful log, for auto-advance. */
  onLogged?: (event: LoggedEvent) => void;
  /** Spec 17.1 AC27: Finish mode. */
  logExtra?: boolean;
  /**
   * Spec 17.9 AC10: whether the card draws the entry panel (live screen only). `false` in docked mode, where the screen
   * draws the current exercise's `EntryRow` in the dock slot instead; the card keeps its header, set rows and Options.
   */
  panel?: boolean;
  /** Spec 17.5: passed straight through to `EntryRow`. */
  restore?: DraftRestore;
  onRestoreDone?: (token: number) => void;
  /** Spec 10.6 AC9: the workout's sections, for the Options panel's Section select (shown only with `onSection`). */
  sections?: readonly WorkoutSection[];
  /** Spec 10.6 AC9: move this exercise to a section (`null` = No section); the server places it. */
  onSection?: (sectionId: string | null) => void;
  /** Spec 10.6 AC11: the card sits in a linked superset run. */
  linked?: boolean;
  /** Spec 17.7 AC19: the live screen's joints with the card above / below in its segment, shown in Options. */
  linkAbove?: CardLink;
  linkBelow?: CardLink;
}

/** One joint of the current card, as `ActiveSession` already computes it for the regroup. */
export interface CardLink {
  otherName: string;
  linked: boolean;
  refusal: string | null;
  disabled: boolean;
  onToggle: () => void;
}

export const SEGMENT_FIRST_REASON = "First exercise in this section";
export const SEGMENT_LAST_REASON = "Last exercise in this section";
/** Spec 17.13 AC14: a segment with no heading (a section-free workout, or the loose tail) says why too. */
export const LOOSE_FIRST_REASON = "First exercise";
export const LOOSE_LAST_REASON = "Last exercise";

export interface MovePlace {
  /** The segment draws a heading (a section, or the loose tail's "Other exercises"). */
  readonly headed: boolean;
  /** First / last row of its segment (where Move stops). */
  readonly segmentFirst: boolean;
  readonly segmentLast: boolean;
  /** First / last exercise of the whole workout. */
  readonly workoutFirst: boolean;
  readonly workoutLast: boolean;
}

/**
 * Spec 17.13 AC14: why a Move button is disabled at its segment's edge; both screens call it. A headed segment keeps the
 * section sentences. With no heading, "First exercise" / "Last exercise" only where they are true, at the workout's own
 * edges (final review I-1): a loose run above the first section has exercises below it, so its last row gets no reason
 * rather than a false one.
 */
export function moveReasonsFor(p: MovePlace): { up: string | null; down: string | null } {
  const up = !p.segmentFirst ? null : p.headed ? SEGMENT_FIRST_REASON : p.workoutFirst ? LOOSE_FIRST_REASON : null;
  const down = !p.segmentLast ? null : p.headed ? SEGMENT_LAST_REASON : p.workoutLast ? LOOSE_LAST_REASON : null;
  return { up, down };
}

/** Row `k` of `segment` in a workout of `total` exercises: the one place both screens get their Move reasons from. */
export const moveReasonsAt = (segment: Pick<SectionSegment, "heading" | "start" | "rows">, k: number, total: number) =>
  moveReasonsFor({
    headed: segment.heading !== null,
    segmentFirst: k === 0,
    segmentLast: k === segment.rows.length - 1,
    workoutFirst: segment.start + k === 0,
    workoutLast: segment.start + k === total - 1,
  });
const NO_REASONS = { up: null, down: null } as const;

const NO_SYNC: ReadonlyMap<string, RowSync> = new Map();

/**
 * One exercise in the session (Spec 06.1 §5.4): its name and modality, an Options row (Move up / Move
 * down / Remove exercise — buttons, not drag-and-drop, D16), and its logged sets. Spec 10.1 adds the
 * routine's target line and notes under the name, display only.
 */
export function ExerciseCard({
  exercise,
  isFirst,
  isLast,
  structureBusy,
  moveBusy = structureBusy,
  onMove,
  onRemove,
  unitPreference,
  targetLine = "",
  accessibleName = null,
  moveReasons = NO_REASONS,
  headingRef,
  onLogged,
  logExtra,
  panel = true,
  restore,
  onRestoreDone,
  sections,
  onSection,
  linked = false,
  linkAbove,
  linkBelow,
}: ExerciseCardProps) {
  // Refactor PR 12d: the values every card on the live screen shares, provided once; the edit screen provides none.
  const { flaggedIds, firstFlaggedId = null, firstFlaggedRef, onGone, sync = NO_SYNC, onDiscardOp, firstFailedId = null, failedRowRef, onOverlayChange } =
    useLiveCard();
  const reasonId = useId();
  const headingId = useId();
  // Spec 18.0 D3: on the edit screen the card keeps its header and set rows and drops the live-only parts.
  const screenMode = useScreenMode();
  const live = screenMode.kind === "live";
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [editing, setEditing] = useState<SetEntry | null>(null);
  // Spec 17.9 Phase B: docked, a logged row loads into the dock (the screen's dock-edit store) instead of the sheet.
  const dockStore = useContext(DockEditContext);
  const dockEditing = useDockEditing(dockStore);
  const docksEdits = live && !panel && dockStore !== null;
  const openSet = (set: SetEntry, from: HTMLElement) => (docksEdits ? dockStore.begin(set, exercise.id, from, from.closest("article")) : setEditing(set));
  const inDock = (set: SetEntry) => docksEdits && dockEditing !== null && dockEditing.exerciseId === exercise.id && setListed([dockEditing.set], set);
  // Spec 18.0 AC8: each opening of the Add set sheet is a new session (a new form, a new idempotency key).
  const addSheet = useSheetSession();
  const adding = addSheet.open;
  const setNote = useSetExerciseNote();
  const noteSheet = useSheetSession();
  const sheetOpen = editing !== null || adding || noteSheet.open;
  // Minors 711, 768: the screen counts this sheet as an overlay for as long as it's open, from before the paint.
  useReportOpen(sheetOpen, onOverlayChange);
  const noteSync = sync.get(exercise.id);
  const hasNote = Boolean(exercise.notes);
  function saveNote(notes: string | null) {
    noteSheet.hide(); // optimistic: the sheet never waits on the network
    if (notes === (exercise.notes ?? null)) return; // unchanged: just close
    setNote.mutate({ id: exercise.id, notes });
  }

  return (
    <article className={styles.card} {...(accessibleName ? { "aria-label": accessibleName } : { "aria-labelledby": headingId })}>
      <header className={styles.header}>
        <div className={styles.titles}>
          <h2 className={styles.name} id={headingId} ref={headingRef} tabIndex={-1}>
            {exercise.exerciseNameSnapshot}
          </h2>
          {/* Spec 17.7 AC21 (D7): while logging, the panel's fields say what is logged; the edit screen keeps the line. */}
          {live ? null : <p className={styles.modality}>{MODALITY_LABELS[exercise.modalitySnapshot]}</p>}
          {targetLine === "" ? null : <p className={styles.target}>{targetLine}</p>}
          {exercise.notes ? <p className={styles.notes}>{exercise.notes}</p> : null}
          {/* Spec 17.7 AC20: the note's sync state stays in the header, drawn only while it is pending or failed (the
              edit screen's sheet waits for the server, so it never has one). The status line's Show scrolls here. */}
          {noteSync ? (
            <div className={styles.noteRow} data-note-action="" ref={exercise.id === firstFailedId ? failedRowRef : undefined}>
              {/* Text, not color alone, marks the state (as for set rows). */}
              {noteSync.state === "pending" ? <span className={styles.pendingTag}>Not saved yet</span> : null}
              {noteSync.state === "failed" ? (
                <>
                  <span className={styles.failedTag}>Couldn't save</span>
                  <Button variant="secondary" aria-label={`Discard note for ${exercise.exerciseNameSnapshot}`} onClick={() => onDiscardOp?.(noteSync.opId)}>
                    Discard
                  </Button>
                </>
              ) : null}
            </div>
          ) : null}
        </div>
        {/* Spec 17.1 AC38 (WCAG 2.5.3): visible text first, the exercise after. */}
        <Button variant="secondary" aria-label={`Options for ${exercise.exerciseNameSnapshot}`} aria-expanded={optionsOpen} onClick={() => setOptionsOpen((open) => !open)}>
          Options
        </Button>
      </header>

      {optionsOpen ? (
        <div className={styles.options}>
          <Button variant="secondary" disabled={isFirst || moveBusy} {...(isFirst && moveReasons.up ? { "aria-describedby": `${reasonId}-up` } : {})} onClick={() => onMove("up")}>
            Move up
          </Button>
          {isFirst && moveReasons.up ? <p id={`${reasonId}-up`} className={styles.reason}>{moveReasons.up}</p> : null}
          <Button variant="secondary" disabled={isLast || moveBusy} {...(isLast && moveReasons.down ? { "aria-describedby": `${reasonId}-down` } : {})} onClick={() => onMove("down")}>
            Move down
          </Button>
          {isLast && moveReasons.down ? <p id={`${reasonId}-down`} className={styles.reason}>{moveReasons.down}</p> : null}
          <Button variant="danger" disabled={structureBusy} onClick={onRemove}>
            Remove exercise
          </Button>
          {/* Spec 17.7 AC20 (§5 order). Spec 18.0 AC12: on the edit screen its sheet waits for the server. Opening the
              sheet keeps the Undo offer off through `onOverlayChange` (Spec 17.5 AC8, minor 711). */}
          <Button
            variant="secondary"
            data-note-action=""
            aria-label={`${hasNote ? "Edit" : "Add"} note for ${exercise.exerciseNameSnapshot}`}
            onClick={() => noteSheet.show(true)}
          >
            {hasNote ? "Edit note" : "Add note"}
          </Button>
          {/* Spec 17.7 AC19, AC23: "Superset with previous: {neighbor}" / "Superset with next: {neighbor}"; either side of a
              joint sends the same regroup (upperId is always the upper card). */}
          {linkAbove ? (
            <LinkToggle
              id={`link-above-${exercise.id}`}
              direction="previous"
              above={linkAbove.otherName}
              below={exercise.exerciseNameSnapshot}
              linked={linkAbove.linked}
              refusal={linkAbove.refusal}
              disabled={linkAbove.disabled}
              onToggle={linkAbove.onToggle}
            />
          ) : null}
          {linkBelow ? (
            <LinkToggle
              id={`link-below-${exercise.id}`}
              direction="next"
              above={exercise.exerciseNameSnapshot}
              below={linkBelow.otherName}
              linked={linkBelow.linked}
              refusal={linkBelow.refusal}
              disabled={linkBelow.disabled}
              onToggle={linkBelow.onToggle}
            />
          ) : null}
          {onSection && sections ? (
            <SectionPicker
              exerciseId={exercise.id}
              value={exercise.sectionId}
              sections={sections}
              linked={linked}
              disabled={structureBusy}
              onChange={onSection}
            />
          ) : null}
        </div>
      ) : null}

      {exercise.sets.length > 0 ? (
        <ol className={styles.sets}>
          {exercise.sets.map((set) => {
            const needsData = flaggedIds.has(set.id);
            const rowSync = sync.get(set.id);
            const edited = inDock(set);
            return (
              <li
                key={set.id}
                ref={set.id === firstFailedId ? failedRowRef : undefined}
                className={rowSync?.state === "failed" ? styles.setRow : undefined}
              >
                <button
                  type="button"
                  ref={set.id === firstFlaggedId ? firstFlaggedRef : undefined}
                  className={[styles.set, needsData ? styles.needsData : "", set.setType === "warmup" ? styles.warmup : "", edited ? selectedRow.selected : ""].filter(Boolean).join(" ")}
                  data-set-type={set.setType}
                  data-needs-data={needsData ? "true" : undefined}
                  // Spec 17.9 AC21: docked, the row is a toggle for its edit in the dock, and Cancel finds it by its key.
                  {...(docksEdits ? { "aria-pressed": edited, "data-set-row": set.clientGeneratedId ?? set.id } : {})}
                  onClick={(event) => openSet(set, event.currentTarget)}
                >
                  <span className={styles.setNumber}>{set.setNumber}</span>
                  <WarmupMark setType={set.setType} />
                  <SetText set={set} modality={exercise.modalitySnapshot} />
                  {/* Text, not color alone, marks the row (AC33). */}
                  {needsData ? <span className={styles.needsDataTag}>Needs data</span> : null}
                  {rowSync?.state === "pending" ? <span className={styles.pendingTag}>Not saved yet</span> : null}
                  {rowSync?.state === "failed" ? <span className={styles.failedTag}>Couldn't save</span> : null}
                  {edited ? <span className={styles.editingTag}>Editing</span> : null}
                  {/* Spec 17.8 AC18: a muted pencil says the row opens its set; aria-hidden, so the name is unchanged. */}
                  <PencilIcon className={styles.setIcon} />
                </button>
                {rowSync?.state === "failed" ? (
                  <span className={styles.rowActions}>
                    {rowSync.status === 422 ? (
                      <Button variant="secondary" aria-label={`Edit set ${set.setNumber} of ${exercise.exerciseNameSnapshot}`} onClick={(event) => openSet(set, event.currentTarget)}>
                        Edit
                      </Button>
                    ) : null}
                    <Button variant="secondary" aria-label={`Discard set ${set.setNumber} of ${exercise.exerciseNameSnapshot}`} onClick={() => onDiscardOp?.(rowSync.opId)}>
                      Discard
                    </Button>
                  </span>
                ) : null}
              </li>
            );
          })}
        </ol>
      ) : null}

      {live ? null : (
        <div className={styles.addSet}>
          <Button
            variant="secondary"
            aria-label={`Add set to ${exercise.exerciseNameSnapshot}`}
            onClick={() => addSheet.show(true)}
          >
            Add set
          </Button>
        </div>
      )}

      {live && panel ? (
        <EntryRow exercise={exercise} unitPreference={unitPreference} onGone={onGone} {...(onLogged ? { onLogged } : {})} {...(logExtra ? { logExtra } : {})} {...(restore ? { restore } : {})} {...(onRestoreDone ? { onRestoreDone } : {})} />
      ) : null}

      {screenMode.kind === "edit" && noteSheet.target !== null ? (
        <EditNoteSheet
          key={noteSheet.sessionKey}
          open={noteSheet.open}
          exercise={exercise}
          onClose={noteSheet.hide}
          mode={screenMode}
        />
      ) : null}
      {live && noteSheet.target !== null ? (
        <NoteSheet
          key={noteSheet.sessionKey}
          open={noteSheet.open}
          exerciseName={exercise.exerciseNameSnapshot}
          initial={exercise.notes}
          onSave={saveNote}
          onClose={noteSheet.hide}
        />
      ) : null}

      <SetEditSheet
        set={editing}
        adding={adding ? { session: addSheet.sessionKey, workoutExerciseId: exercise.id, sets: exercise.sets } : null}
        modality={exercise.modalitySnapshot}
        exerciseName={exercise.exerciseNameSnapshot}
        unitPreference={unitPreference}
        onClose={() => {
          setEditing(null);
          addSheet.hide();
        }}
        onGone={onGone}
      />
    </article>
  );
}

export interface CollapsedExerciseProps {
  exercise: WorkoutExerciseDetail;
  summary: CollapsedSummary;
  /** The article's name: the superset label in a run, else the exercise's name (as on the expanded card). */
  accessibleName?: string | null;
  sync?: ReadonlyMap<string, RowSync>;
  onSelect: () => void;
}

/**
 * Spec 17.1 AC9–AC10: an exercise that is not current is one summary line. The whole line is the heading's button;
 * it mounts no entry row, sheet or Options (one extra tap to edit or move, §6.3).
 */
export function CollapsedExercise({ exercise, summary, accessibleName = null, sync = NO_SYNC, onSelect }: CollapsedExerciseProps) {
  const state = collapsedSync(exercise, sync);
  return (
    <article className={`${styles.card} ${styles.collapsed}`} aria-label={accessibleName ?? exercise.exerciseNameSnapshot}>
      <h2 className={styles.collapsedHeading}>
        <button type="button" className={styles.summary} aria-expanded={false} aria-label={summary.name} onClick={onSelect}>
          <span className={styles.summaryText}>{summary.text}</span>
          {summary.done ? <CheckIcon className={styles.check} /> : null}
        </button>
      </h2>
      {/* Text, not color alone, marks the state (06.2 AC14). */}
      {state === "pending" ? <span className={styles.pendingTag}>Not saved yet</span> : null}
      {state === "failed" ? <span className={styles.failedTag}>Couldn't save</span> : null}
    </article>
  );
}
