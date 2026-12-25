import { useContext, useId, useLayoutEffect, useState, type ReactNode } from "react";

import { ActionBar } from "../../ui/ActionBar";
import { Button } from "../../ui/Button";
import barStyles from "./ActiveSession.module.css";
import styles from "./DockBar.module.css";
import { DockEditContext, useDockEdit, type DockConfirm } from "./dockEdit";
import { LogActionContext } from "./logAction";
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
  // AC28 (final review): the confirm's buttons sit over the bar's button, so a double tap's second tap lands on the bar
  // the first tap brings back (the next set's Log after a delete, Save after Keep set). Each tap stamps the bar's
  // window under the confirm's own owner, and `data-log-bar` keeps the bar's capture listener from clearing the stamp,
  // so a bar tap inside 600 ms belongs to another owner and is swallowed.
  const logStore = useContext(LogActionContext);
  const [owner] = useState(() => Symbol("dock confirm"));
  const stamped = (run: () => void) => () => {
    if (logStore) logStore.lastTap = { at: Date.now(), owner };
    run();
  };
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
        <Button variant="secondary" ref={keepRef} data-log-bar="" aria-describedby={questionId} disabled={deleting} onClick={stamped(keep)}>
          Keep set
        </Button>
        <Button variant="danger" data-log-bar="" aria-describedby={questionId} busy={deleting} onClick={stamped(onDelete)}>
          Delete set
        </Button>
      </div>
    </ActionBar>
  );
}
