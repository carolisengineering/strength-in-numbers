import { useEffect } from "react";

import { useQuietPost } from "../auth/useQuietPost";
import { browserSenderDeps, startTelemetry, stopTelemetry } from "../observability/telemetrySender";

/**
 * Spec 13.2 §6.5: the usage and speed sender runs only while signed in. Mounted in `ProtectedLayout`'s signed-in
 * branch, so the front door and `/callback` never send (AC23); unmounting (a sign-out, an account deleted) empties the
 * batch without sending, as `logoutAndClear` does first.
 */
export function AppTelemetry(): null {
  const post = useQuietPost();
  useEffect(() => {
    startTelemetry(browserSenderDeps(post));
    return stopTelemetry;
  }, [post]);
  return null;
}
