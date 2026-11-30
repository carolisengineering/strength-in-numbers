import { localStorageAdapter, type StorageAdapter } from "../storage/storage";

/**
 * "Keep screen on during workouts" (#108): on by default, a per-device preference like the theme. The key lives
 * under `sin:pref:`, which is NOT in `USER_DATA_KEY_PREFIXES`, so logout keeps it. Only "off" is stored.
 */
export const KEEP_AWAKE_KEY = "sin:pref:keep-awake";

/**
 * A choice the device's storage refused (private mode, a full quota): it holds for this page view, so the workout
 * screen does what the setting shows. `null` once a write succeeds. Only for the device's own storage, not a passed
 * adapter (as `hevyAutoPush.ts`).
 */
let unsaved: boolean | null = null;

/** The stored choice; anything unreadable or unknown means on. Never throws. */
export function readKeepAwake(storage?: StorageAdapter): boolean {
  if (storage === undefined && unsaved !== null) return unsaved;
  try {
    return (storage ?? localStorageAdapter()).get(KEEP_AWAKE_KEY) !== "off";
  } catch {
    return true;
  }
}

/** Store a choice; on removes the key. A failed write holds for this page view only. */
export function setKeepAwake(on: boolean, storage?: StorageAdapter): void {
  try {
    const store = storage ?? localStorageAdapter();
    if (on) store.remove(KEEP_AWAKE_KEY);
    else store.set(KEEP_AWAKE_KEY, "off");
    if (storage === undefined) unsaved = null;
  } catch {
    if (storage === undefined) unsaved = on;
  }
}

/** Forget a held choice, so one test file's refused write never reaches the next (called from the web test setup). */
export function resetKeepAwakeForTests(): void {
  unsaved = null;
}

/** Whether this browser can hold a screen wake lock (the Screen Wake Lock API). */
export function wakeLockSupported(): boolean {
  return typeof navigator !== "undefined" && "wakeLock" in navigator;
}
