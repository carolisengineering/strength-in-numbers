import { useSyncExternalStore } from "react";

/**
 * Spec 17.9 §5.1, D2: the docked set panel's form, from the screen's height. "full" from 41.5rem tall (the dock's 369 px
 * plus the chrome plus `--dock-list-min`), "compact" from 36rem (its 276 px form), else "inline" (today's panel in the
 * card). In rem, so Large Text (Spec 17.14) and browser zoom fall back sooner, as D2 intends. The keyboard never
 * changes the mode (§6.1): iOS covers the layout viewport instead of shrinking it, and these queries read that.
 *
 * One `MediaQueryList` per query, kept per `window.matchMedia` (as `useIsDesktop` keeps its one), read with
 * `useSyncExternalStore`, so the first render is right. jsdom has no `matchMedia`, so every test draws "inline" unless
 * it calls `setDockForm` (`src/test/desktop.ts`).
 */
export const DOCK_FULL_QUERY = "(min-height: 41.5rem)";
export const DOCK_COMPACT_QUERY = "(min-height: 36rem)";

export type DockMode = "full" | "compact" | "inline";

let kept: { matchMedia: typeof window.matchMedia; full: MediaQueryList; compact: MediaQueryList } | null = null;

function dockLists(): { full: MediaQueryList; compact: MediaQueryList } | null {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return null;
  if (kept?.matchMedia !== window.matchMedia) {
    kept = { matchMedia: window.matchMedia, full: window.matchMedia(DOCK_FULL_QUERY), compact: window.matchMedia(DOCK_COMPACT_QUERY) };
  }
  return kept;
}

function subscribe(onChange: () => void): () => void {
  const lists = dockLists();
  if (!lists) return () => {};
  lists.full.addEventListener("change", onChange);
  lists.compact.addEventListener("change", onChange);
  return () => {
    lists.full.removeEventListener("change", onChange);
    lists.compact.removeEventListener("change", onChange);
  };
}

function getSnapshot(): DockMode {
  const lists = dockLists();
  if (!lists) return "inline";
  if (lists.full.matches) return "full";
  return lists.compact.matches ? "compact" : "inline";
}

export function useDockMode(): DockMode {
  return useSyncExternalStore(subscribe, getSnapshot, () => "inline");
}

/** Tests: forget the kept lists, so a fake installed afterwards is read again. */
export function resetDockListsForTests(): void {
  kept = null;
}
