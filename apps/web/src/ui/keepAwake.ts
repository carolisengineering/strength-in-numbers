import type { StorageAdapter } from "../storage/storage";
import { reportError } from "../observability/reportError";
import { DevicePreference, onDevicePreferenceTestReset, type PreferenceCodec } from "./devicePreference";

/**
 * "Keep screen on during workouts" (#108): on by default, a per-device preference like the theme. The key lives
 * under `sin:pref:`, which is NOT in `USER_DATA_KEY_PREFIXES`, so logout keeps it. Only "off" is stored.
 */
export const KEEP_AWAKE_KEY = "sin:pref:keep-awake";

/** On unless "off" is stored; on removes the key. */
const codec: PreferenceCodec<boolean> = { parse: (raw) => raw !== "off", format: (on) => (on ? null : "off") };

/**
 * The device's own preference. A choice its storage refused (private mode, a full quota) is held there for this page
 * view, so the workout screen does what the setting shows; a successful write clears it. A passed adapter gets a
 * throwaway instance, so it never reads or sets that hold (as `hevyAutoPush.ts`), and hears no other tab (minor 901).
 */
// Refactor 2 PR 3b §4.4: the device's own storage refusing is reported once a page load (a passed adapter's never is).
const device = new DevicePreference(KEEP_AWAKE_KEY, codec, undefined, undefined, {
  onRefused: (op) => reportError(new Error("device preference refused"), { source: "device-preference", op, preference: "keep-awake" }),
});
const instanceFor = (storage?: StorageAdapter): DevicePreference<boolean> =>
  storage === undefined ? device : new DevicePreference(KEEP_AWAKE_KEY, codec, storage);

/** The stored choice; anything unreadable or unknown means on. Never throws. */
export function readKeepAwake(storage?: StorageAdapter): boolean {
  return instanceFor(storage).read();
}

/** Store a choice; on removes the key. A failed write holds for this page view only. */
export function setKeepAwake(on: boolean, storage?: StorageAdapter): void {
  instanceFor(storage).write(on);
}

/** Forget a held choice, so one test file's refused write never reaches the next (called from the web test setup). */
export function resetKeepAwakeForTests(): void {
  device.resetForTests();
}
onDevicePreferenceTestReset(resetKeepAwakeForTests);

/** Whether this browser can hold a screen wake lock (the Screen Wake Lock API). */
export function wakeLockSupported(): boolean {
  return typeof navigator !== "undefined" && "wakeLock" in navigator;
}
