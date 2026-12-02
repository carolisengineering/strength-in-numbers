import type { StorageAdapter } from "../storage/storage";
import { DevicePreference, type PreferenceCodec } from "./devicePreference";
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
 * of the choice (minor 264). A passed adapter gets a throwaway instance: it never reads or sets that hold, and its write
 * tells no listener.
 */
const device = new DevicePreference(HEVY_AUTO_PUSH_KEY, codec);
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

/**
 * Minor 264: hears a change to the device's choice, from this tab or another (the `storage` event). Another tab's write
 * is what storage now holds, so it replaces a choice this page view kept after a refused write.
 */
export function subscribeHevyAutoPush(listener: () => void): () => void {
  return device.subscribe(listener);
}

/** The device's choice, following every change (the switch, and what the workout screen shows with it). */
export function useHevyAutoPushOn(): boolean {
  return usePreference(device);
}
