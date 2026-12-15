import type { StorageAdapter } from "../storage/storage";
import { reportError } from "../observability/reportError";
import { DevicePreference, onDevicePreferenceTestReset, type PreferenceCodec } from "./devicePreference";
import { usePreference } from "./usePreference";

/**
 * Spec 20.2 AC23: "Send each workout to Hevy when I finish it" — off by default, a per-device preference like
 * keep-awake. The key lives under `sin:pref:`, which is NOT in `USER_DATA_KEY_PREFIXES`, so logout keeps it (the Hevy
 * key itself is user data, so a different person signing in sends nothing). Only "on" is stored.
 */
export const HEVY_AUTO_PUSH_KEY = "sin:pref:hevy-auto-push";

/** Off unless "on" is stored; off removes the key. */
const codec: PreferenceCodec<boolean> = { parse: (raw) => raw === "on", format: (on) => (on ? "on" : null) };

/**
 * The device's own preference. A choice its storage refused (private mode, a full quota) is held there for this page
 * view, so the switch and what auto-push does agree; a successful write clears it. Its listeners are this tab's readers
 * of the choice (minor 264). A passed adapter gets a throwaway instance: it never reads or sets that hold, its write
 * tells no listener, and it hears no other tab (minor 901).
 */
// Refactor 2 PR 3b §4.4: the device's own storage refusing is reported once a page load (a passed adapter's never is).
const device = new DevicePreference(HEVY_AUTO_PUSH_KEY, codec, undefined, undefined, {
  onRefused: (op) => reportError(new Error("device preference refused"), { source: "device-preference", op, preference: "hevy-auto-push" }),
});
const instanceFor = (storage?: StorageAdapter): DevicePreference<boolean> =>
  storage === undefined ? device : new DevicePreference(HEVY_AUTO_PUSH_KEY, codec, storage);

/** The stored choice; anything unreadable or unknown means off. Never throws. */
export function isHevyAutoPushOn(storage?: StorageAdapter): boolean {
  return instanceFor(storage).read();
}

/** Store a choice; off removes the key. A failed write holds for this page view only. */
export function setHevyAutoPush(on: boolean, storage?: StorageAdapter): void {
  instanceFor(storage).write(on);
}

/** Forget a held choice, so one test file's refused write never reaches the next (called from the web test setup). */
export function resetHevyAutoPushForTests(): void {
  device.resetForTests();
}
onDevicePreferenceTestReset(resetHevyAutoPushForTests);

/** The device's choice, following every change (the switch, and what the workout screen shows with it). */
export function useHevyAutoPushOn(): boolean {
  return usePreference(device);
}
