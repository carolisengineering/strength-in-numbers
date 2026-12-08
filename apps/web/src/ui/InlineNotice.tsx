import type { ReactNode } from "react";

import { Button } from "./Button";
import styles from "./InlineNotice.module.css";

export interface InlineNoticeProps {
  tone?: "info" | "warning" | "error";
  children: ReactNode;
  /** Shown for support correlation (Spec 04.1's pattern). */
  requestId?: string | null;
  actionLabel?: string;
  onAction?: () => void;
  /** Given only for a message the reader may put away (a one-line notice, not an error to act on). */
  onDismiss?: () => void;
  /** `false` draws no role, for a notice placed inside a live region that announces it (a sheet's save failure). */
  live?: boolean;
  /** Put on the notice's root as `data-testid`. */
  testId?: string;
}

/** Minor 816: the one place the request id's label is written; `InlineNotice` and the retry screen draw it. */
export function RequestId({ id, testId }: { id: string; testId?: string }) {
  return (
    <p className={styles.requestId} data-testid={testId}>
      Request ID: {id}
    </p>
  );
}

/**
 * An in-shell message (Spec 06.1 D12). Unlike `RetryScreen` it renders no `<main>` of its own, so it
 * can sit inside `AppShell`'s `<main>` without nesting landmarks. Errors and warnings are alerts
 * (announced at once); information is a polite status. The tone is also carried by a text prefix,
 * never by colour alone.
 */
export function InlineNotice({
  tone = "info",
  children,
  requestId,
  actionLabel,
  onAction,
  onDismiss,
  live = true,
  testId,
}: InlineNoticeProps) {
  return (
    <div
      className={`${styles.notice} ${styles[tone]}`}
      role={live ? (tone === "info" ? "status" : "alert") : undefined}
      data-testid={testId}
    >
      <p className={styles.message}>{children}</p>
      {requestId ? <RequestId id={requestId} /> : null}
      {actionLabel && onAction ? (
        <Button variant="secondary" onClick={onAction}>
          {actionLabel}
        </Button>
      ) : null}
      {onDismiss ? (
        <Button variant="secondary" onClick={onDismiss}>
          Dismiss
        </Button>
      ) : null}
    </div>
  );
}
