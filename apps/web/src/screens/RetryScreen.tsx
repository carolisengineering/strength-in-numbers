import { Button } from "../ui/Button";
import { RequestId } from "../ui/RequestId";
import { FrontDoor, frontDoorStyles } from "./FrontDoor";

export interface RetryScreenProps {
  onRetry: () => void;
  /** The failing request id, shown for support correlation (Spec 04.0 §5 / §9). */
  requestId?: string;
  /**
   * Minor 1189: `me` is being re-read. Only an account that already loaded keeps this screen up while it re-reads (a
   * query with no data goes back to the gate's spinner), so this is what shows the tap took.
   */
  busy?: boolean;
}

/**
 * Retry screen for a `503 auth-unavailable` or a network failure from
 * `GET /v1/me` (Spec 04.0 §5, AC10), on the front door since minor 816, built like `AuthError`: the name is
 * decorative and the problem is the screen's heading. "Try again" re-runs the `me` query; it does
 * NOT log the user out (the session may still be good).
 */
export function RetryScreen({ onRetry, requestId, busy = false }: RetryScreenProps) {
  return (
    <FrontDoor testId="retry-screen" decorativeName>
      <div className={`${frontDoorStyles.line} ${frontDoorStyles.errorLine}`}>
        <h1 className={frontDoorStyles.errorHeading}>Couldn&apos;t reach the server</h1>
        <p>Check your connection and try again.</p>
        {requestId ? <RequestId id={requestId} testId="retry-request-id" /> : null}
      </div>
      <Button block busy={busy} className={frontDoorStyles.action} onClick={onRetry}>
        Try again
      </Button>
    </FrontDoor>
  );
}
