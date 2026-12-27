import { http } from "msw";

import { API_BASE_URL } from "./env";
import { server } from "./msw/server";
import { observability } from "./observabilityStub";

/** Spec 13.2 AC24: whether a screen has called `useScreenShown(screen, true)` (the setup's spy). */
export function markedShown(screen: string): boolean {
  return observability.useScreenShown.mock.calls.some(([name, ready]) => name === screen && ready === true);
}

/**
 * Holds every `GET` to `path` (an MSW path under the test API, `:params` allowed) until `release()`, then lets it
 * fall through to the handlers behind it (the workout fake's). `reached()` says one has arrived.
 */
export function holdGet(path: string): { reached: () => boolean; release: () => void } {
  let arrived = false;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  server.use(
    http.get(`${API_BASE_URL}${path}`, async () => {
      arrived = true;
      await gate;
    }),
  );
  return { reached: () => arrived, release };
}
