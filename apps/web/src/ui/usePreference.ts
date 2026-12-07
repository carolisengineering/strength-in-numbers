import { useCallback, useSyncExternalStore } from "react";

import type { DevicePreference } from "./devicePreference";

/**
 * A device preference's value, following every write in this tab and another tab's (refactor PR 7b). Only a primitive
 * value (minor 900): `useSyncExternalStore` compares snapshots by identity, so an object parsed on each read would loop.
 */
export function usePreference<T extends string | number | boolean | null>(pref: DevicePreference<T>): T {
  // Stable per instance, so React subscribes once, not on every render.
  const subscribe = useCallback((listener: () => void) => pref.subscribe(listener), [pref]);
  const read = useCallback(() => pref.read(), [pref]);
  return useSyncExternalStore(subscribe, read);
}
