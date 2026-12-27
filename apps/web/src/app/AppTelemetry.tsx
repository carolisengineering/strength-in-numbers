import { useEffect } from "react";

import { useQuietPost } from "../auth/useQuietPost";
import { browserSenderDeps, startTelemetry, stopTelemetry } from "../observability/telemetrySender";
import { registerVitals } from "../observability/vitals";

/**
 * Spec 13.2 §6.5: the usage and speed sender runs only while signed in. Mounted in `ProtectedLayout`'s signed-in
 * branch, so the front door and `/callback` never send (AC23); unmounting (a sign-out, an account deleted) empties the
 * batch without sending, as `logoutAndClear` does first. Web Vitals are registered here, once per page (AC25).
 */
export function AppTelemetry(): null {
  const post = useQuietPost();
  useEffect(() => {
    startTelemetry(browserSenderDeps(post));
    // AC25: once per page; a reading that arrives while signed out goes nowhere.
    registerVitals();
    return stopTelemetry;
  }, [post]);
  return null;
}
