import { ActionBar } from "../../ui/ActionBar";
import { Button } from "../../ui/Button";
import styles from "./ActiveSession.module.css";
import { LogBarButton, type BarAction } from "./LogBarButton";
import { confirmationLine, notSavedYet, statusLineText, undoName } from "./undoOffer";
import type { useUndoLastLog } from "./useUndoLastLog";

/**
 * The live workout's bottom bar (refactor PR 12a): the status line, Undo and the bar's button. The screen computes what
 * it shows, because the Workout menu reads the same values. It renders inside the screen's `LogActionContext`, and its
 * classes stay in `ActiveSession.module.css`, where the undo and logging-loop tests read them.
 */
export function SessionBar({
  undo,
  totalSets,
  lockedText,
  unsavedKinds,
  barAction,
  editing = false,
}: {
  undo: ReturnType<typeof useUndoLastLog>;
  totalSets: number;
  lockedText: string | null;
  unsavedKinds: readonly string[];
  barAction: BarAction;
  /** Spec 17.9 Phase B (design call 6): a set is being edited in the dock, so Undo is not offered. */
  editing?: boolean;
}) {
  return (
    <ActionBar data-testid="session-bar" data-session-bar="" className={styles.sessionBar}>
      {/* Spec 17.4 AC10, AC11: one line, always reserved, so a message never moves the button under a thumb. Spec 17.5 AC2: Undo shares that line. */}
      {/* Minor 426: left-aligned from the offer through the undo's own line, so the text doesn't jump on the tap. */}
      <div className={styles.statusRow} {...(undo.offer || undo.undoText !== null ? { "data-undo": "" } : {})}>
        <p className={styles.sessionStatus} data-testid="session-status" data-session-status="">
          {statusLineText({
            undo: undo.undoText,
            messages: [
              totalSets === 0 ? "Log at least one set to finish" : null,
              lockedText ?? notSavedYet(unsavedKinds),
            ].filter((message) => message !== null),
            confirmation: undo.offer ? confirmationLine(undo.offer.row.setNumber, undo.offer.value) : null,
          })}
        </p>
        {undo.offer && !editing ? (
          <Button
            variant="secondary"
            className={styles.undo}
            aria-label={undoName(undo.offer.row.setNumber, undo.offer.value, undo.offer.exerciseName)}
            // A pointer tap never takes focus from Log (AC13).
            onMouseDown={(event) => event.preventDefault()}
            onClick={undo.undo}
          >
            Undo
          </Button>
        ) : null}
      </div>
      <LogBarButton action={barAction} />
    </ActionBar>
  );
}
