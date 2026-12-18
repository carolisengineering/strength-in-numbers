import { useSyncExternalStore } from "react";

/**
 * Spec 17.12 AC1: the one `matchMedia` string for the desktop layout. It repeats `--bp-desktop` (`tokens.css`) as a
 * literal, because a custom property can't be read inside a media condition; `breakpoints.test.ts` keeps them equal.
 */
export const DESKTOP_QUERY = "(min-width: 64rem)";

/** The kept list and the `matchMedia` it came from; nothing is read at module load. */
let kept: { matchMedia: typeof window.matchMedia; list: MediaQueryList } | null = null;

/**
 * The desktop query's list, or `null` where there is no `matchMedia`. One list, made on first use and kept with the
 * `matchMedia` it came from; a different function (a test's fake installed or removed) gets a new one (minor 651).
 */
function desktopList(): MediaQueryList | null {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return null;
  if (kept?.matchMedia !== window.matchMedia) kept = { matchMedia: window.matchMedia, list: window.matchMedia(DESKTOP_QUERY) };
  return kept.list;
}

function subscribe(onChange: () => void): () => void {
  const list = desktopList();
  if (!list) return () => {};
  list.addEventListener("change", onChange);
  return () => list.removeEventListener("change", onChange);
}

const getSnapshot = (): boolean => desktopList()?.matches ?? false;

/**
 * Spec 17.12 AC2: whether the window is at the desktop width (64rem and wider). Read through `useSyncExternalStore`,
 * so the first render already has the answer (no flash of the phone layout) and a resize across 64rem re-renders.
 * False where there is no `matchMedia` (jsdom), so tests run the phone layout unless they call `setDesktop`.
 */
export function useIsDesktop(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, () => false);
}

/** Test-only (minor 1280): forget the kept list, so a test that re-mocks the same `matchMedia` is read again. */
export function resetDesktopListForTests(): void {
  kept = null;
}
