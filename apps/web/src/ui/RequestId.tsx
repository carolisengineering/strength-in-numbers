import styles from "./RequestId.module.css";

/** Minor 816: the one place the request id's label is written; `InlineNotice` and the retry screen draw it. */
export function RequestId({ id, testId }: { id: string; testId?: string }) {
  return (
    <p className={styles.requestId} data-testid={testId}>
      Request ID: {id}
    </p>
  );
}
