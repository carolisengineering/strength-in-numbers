import { useCallback, useSyncExternalStore } from "react";

import type { DevicePreference } from "./devicePreference";

/** A device preference's value, following every write in this tab and another tab's (refactor PR 7b). */
export function usePreference<T>(pref: DevicePreference<T>): T {
  // Stable per instance, so React subscribes once, not on every render.
  const subscribe = useCallback((listener: () => void) => pref.subscribe(listener), [pref]);
  const read = useCallback(() => pref.read(), [pref]);
  return useSyncExternalStore(subscribe, read);
}
