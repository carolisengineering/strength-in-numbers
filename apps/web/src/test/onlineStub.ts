import { onlineManager } from "@tanstack/react-query";
import { afterEach, vi } from "vitest";

/**
 * Stub `navigator.onLine` for the whole file and put the browser and TanStack's `onlineManager` (a module singleton,
 * so an offline test would pause the next) back online after each test. Call it once at module scope, **after** the
 * file's own top-level `afterEach`: after hooks run as a stack, so this reset then runs before the file's cleanup, as
 * it did when each file wrote it first in its own hook.
 */
export function stubOnline(): { set(online: boolean): void } {
  let online = true;
  vi.spyOn(navigator, "onLine", "get").mockImplementation(() => online);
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
