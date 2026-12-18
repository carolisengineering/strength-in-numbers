import type { StorageAdapter } from "../storage/storage";
import { reportError } from "../observability/reportError";
import { DevicePreference, onDevicePreferenceTestReset, type PreferenceCodec } from "./devicePreference";

/**
 * The Light / Dark / System preference (Spec 17.0 §6.1, D14, D15). React-free so `bootstrap()` can apply it
 * before anything renders.
 *
 * It is a per-device preference, not the user's data: the key lives under `sin:pref:`, which is deliberately
 * NOT in `USER_DATA_KEY_PREFIXES`, so logout keeps it (clearing it would flip the theme at every sign-out).
 * `tokens.css` reads the choice from `data-theme` on <html>; with no attribute (System) the OS decides.
 */
export const THEME_KEY = "sin:pref:theme";

export type ThemePreference = "light" | "dark" | "system";

function isForced(value: string | null): value is "light" | "dark" {
  return value === "light" || value === "dark";
}

function apply(pref: ThemePreference): void {
  const root = document.documentElement;
  if (isForced(pref)) root.dataset.theme = pref;
  else delete root.dataset.theme;
  syncThemeColor(pref);
}

/**
 * The browser's own bar follows the page, not only the OS. index.html carries one `theme-color` tag per OS
 * scheme (`media="(prefers-color-scheme: …)"`), each set to that theme's ground. A forced theme copies its own
 * tag's color into both, so whichever tag the browser matches agrees; System restores each tag's original.
 * No color is written here: the values come from the tags (AC5 pins them to tokens.css).
 */
function syncThemeColor(pref: ThemePreference): void {
  const metas = [...document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')];
  for (const meta of metas) meta.dataset.osContent ??= meta.content;
  const forced = isForced(pref) ? metas.find((m) => new RegExp(`prefers-color-scheme:\\s*${pref}\\b`).test(m.media))?.dataset.osContent : undefined;
  for (const meta of metas) meta.content = forced ?? meta.dataset.osContent!;
}

/** Only a forced theme is stored; System removes the key. */
const codec: PreferenceCodec<ThemePreference> = {
  parse: (raw) => (isForced(raw) ? raw : "system"),
  format: (pref) => (isForced(pref) ? pref : null),
};

/**
 * The device's own preference. A choice its storage refused (private mode, a full quota) is held there for this page
 * view, so Profile shows the theme the page shows; a successful write clears it. A passed adapter gets a throwaway
 * instance, so it never reads or sets that hold (as `hevyAutoPush.ts`), and hears no other tab (minor 901).
 */
// Refactor 2 PR 3b §4.4: the device's own storage refusing is reported once a page load (a passed adapter's never is).
const device = new DevicePreference(THEME_KEY, codec, undefined, undefined, {
  onRefused: (op) => reportError(new Error("device preference refused"), { source: "device-preference", op, preference: "theme" }),
});
const instanceFor = (storage?: StorageAdapter): DevicePreference<ThemePreference> =>
  storage === undefined ? device : new DevicePreference(THEME_KEY, codec, storage);

/** The stored choice (or a held one, above); anything unreadable or unknown means System. Never throws. */
export function readThemePreference(storage?: StorageAdapter): ThemePreference {
  return instanceFor(storage).read();
}

/** Re-apply the stored choice. The first statement of `bootstrap()`, before React mounts (AC23). */
export function applyStoredTheme(storage?: StorageAdapter): void {
  apply(readThemePreference(storage));
}

/**
 * Store and apply a choice; System removes the key. A failed write still applies, and `readThemePreference()` returns
 * the held choice, for this page view: a reload goes back to what is stored.
 */
export function setThemePreference(pref: ThemePreference, storage?: StorageAdapter): void {
  apply(pref);
  instanceFor(storage).write(pref);
}

/** The stops of the followers still running, so the test reset can end them (minor 1137). */
const followers = new Set<() => void>();

/**
 * Minor 1088: another tab's write to the theme is re-applied to the page right away, a held choice included (Spec 17.0
 * §6.1); this tab's own writes re-apply the value it has just applied. Started by `bootstrap()` for the page's life.
 * Returns the stop.
 */
export function followThemeAcrossTabs(): () => void {
  const unsubscribe = device.subscribe(() => apply(device.read()));
  const stop = (): void => {
    if (!followers.delete(stop)) return;
    unsubscribe();
  };
  followers.add(stop);
  return stop;
}

/**
 * Hears every write to the device's theme, this tab's and another's, so Profile's open strip shows what the page shows
 * (minor 1088, final review). Returns the unsubscribe.
 */
export function subscribeThemePreference(listener: () => void): () => void {
  return device.subscribe(listener);
}

/**
 * Forget a held choice, so one test file's refused write never reaches the next (called from the web test setup), and
 * stops every follower, so a test that boots the app leaves no theme listener for the next (minor 1137).
 */
export function resetThemeForTests(): void {
  for (const stop of [...followers]) stop();
  device.resetForTests();
}
onDevicePreferenceTestReset(resetThemeForTests);
