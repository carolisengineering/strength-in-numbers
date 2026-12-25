import { useContext, useId, useLayoutEffect, type ReactNode } from "react";

import { ActionBar } from "../../ui/ActionBar";
import { Button } from "../../ui/Button";
import barStyles from "./ActiveSession.module.css";
import styles from "./DockBar.module.css";
import { DockEditContext, useDockEdit, type DockConfirm } from "./dockEdit";
import sheetStyles from "./SetEditSheet.module.css";

/**
 * Spec 17.9 AC25: the dock's bar. While the edit asks "Delete set N?", its confirm takes the session bar's place, so
 * the answer is where the thumb already is; otherwise the session bar.
 */
export function DockBar({ sessionBar }: { sessionBar: ReactNode }) {
  const confirm = useDockEdit(useContext(DockEditContext)).confirm;
  return confirm === null ? sessionBar : <DockConfirmRow {...confirm} />;
}

/** The confirm in the session bar's box (its classes): the question as the status line, then Keep set and Delete set. */
export function DockConfirmRow({ question, deleting, keep, onDelete, keepRef }: DockConfirm) {
  const questionId = useId();
  // Opening the confirm focuses Keep set, so a stray Enter keeps the set (Spec 17.5 AC18); it mounts after the form's
  // own confirm state changes, so it takes the focus itself.
  useLayoutEffect(() => {
    keepRef.current?.focus();
  }, [keepRef]);
  return (
    <ActionBar data-testid="session-bar" data-session-bar="" className={barStyles.sessionBar}>
      <div className={barStyles.statusRow}>
        <p className={barStyles.sessionStatus} data-session-status="">
          <span id={questionId} className={sheetStyles.question}>
            {question}
          </span>
        </p>
      </div>
      <div className={styles.actions}>
        <Button variant="secondary" ref={keepRef} aria-describedby={questionId} disabled={deleting} onClick={keep}>
          Keep set
        </Button>
        <Button variant="danger" aria-describedby={questionId} busy={deleting} onClick={onDelete}>
          Delete set
        </Button>
      </div>
    </ActionBar>
  );
}
