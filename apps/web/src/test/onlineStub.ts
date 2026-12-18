import { onlineManager } from "@tanstack/react-query";
import { afterEach, beforeEach, vi } from "vitest";

/**
 * Stub `navigator.onLine` for the whole file and put the browser and TanStack's `onlineManager` (a module singleton,
 * so an offline test would pause the next) back online after each test. Call it once at module scope, **after** the
 * file's own top-level `afterEach`: after hooks run as a stack, so this reset then runs before the file's cleanup, as
 * it did when each file wrote it first in its own hook.
 *
 * A `beforeEach` installs the spy again, so a `vi.restoreAllMocks()` in one test can't remove it for the rest
 * (minor 947). A file goes offline inside a test, or in a `beforeEach` registered after this call; never in a
 * `beforeAll`, which this call's `beforeEach` undoes before the first test (minor 1236). `onlineStub.test.ts` checks
 * every caller's order.
 */
export function stubOnline(): { set(online: boolean): void } {
  let online = true;
  vi.spyOn(navigator, "onLine", "get").mockImplementation(() => online);
  beforeEach(() => {
    vi.spyOn(navigator, "onLine", "get").mockImplementation(() => online);
    online = true;
    onlineManager.setOnline(true);
  });
  afterEach(() => {
    online = true;
    onlineManager.setOnline(true);
  });
  return {
    set(next: boolean) {
      online = next;
    },
  };
}
