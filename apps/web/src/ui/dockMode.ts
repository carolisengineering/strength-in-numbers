import { useSyncExternalStore } from "react";

import { rootTextScale } from "./textSize";

/**
 * Spec 17.9 §5.1, D2: the docked set panel's form, from the screen's height: each form from the height where it
 * fits as built, over the header, the nav and `--dock-list-min`. "full" from 44.25rem (the 411 px dock; the spec's
 * 41.5rem was its 369 px budget), "compact" from 38.5rem (36rem was its 276 px budget); at the budgets' heights Log
 * was cut off (the screens run, owner option 1, 2026-12-24). Else "inline" (today's panel in the card). Browser zoom
 * shrinks the viewport's rem height, so it falls back sooner by itself. Large Text (Spec 17.14) does not: a media
 * query's `rem` is the browser's first font size, never the root size `textSize` writes, so the heights are
 * multiplied by `rootTextScale()` and the queries asked at those heights (the literals below at 100%), as D2 intends.
 * The keyboard never changes the mode (§6.1): iOS covers the layout viewport instead of shrinking it, and these
 * queries read that.
 *
 * One `MediaQueryList` per query, kept per `window.matchMedia` and text scale (as `useIsDesktop` keeps its one), read
 * with `useSyncExternalStore`, so the first render is right; a change to the root's `style` (a new text size) is watched
 * too. jsdom has no `matchMedia`, so every test draws "inline" unless
 * it calls `setDockForm` (`src/test/desktop.ts`).
 */
export const DOCK_FULL_QUERY = "(min-height: 44.25rem)";
export const DOCK_COMPACT_QUERY = "(min-height: 38.5rem)";

export type DockMode = "full" | "compact" | "inline";

const FULL_REM = 44.25;
const COMPACT_REM = 38.5;

type DockLists = { matchMedia: typeof window.matchMedia; scale: number; full: MediaQueryList; compact: MediaQueryList };

let kept: DockLists | null = null;

function queryAt(rem: number, scale: number, literal: string): string {
  return scale === 1 ? literal : `(min-height: ${Math.round(rem * scale * 1000) / 1000}rem)`;
}

function dockLists(): DockLists | null {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return null;
  const scale = rootTextScale();
  if (kept?.matchMedia !== window.matchMedia || kept.scale !== scale) {
    kept = {
      matchMedia: window.matchMedia,
      scale,
      full: window.matchMedia(queryAt(FULL_REM, scale, DOCK_FULL_QUERY)),
      compact: window.matchMedia(queryAt(COMPACT_REM, scale, DOCK_COMPACT_QUERY)),
    };
  }
  return kept;
}

function subscribe(onChange: () => void): () => void {
  let lists = dockLists();
  if (!lists) return () => {};
  const attach = (l: DockLists) => {
    l.full.addEventListener("change", onChange);
    l.compact.addEventListener("change", onChange);
  };
  const detach = (l: DockLists) => {
    l.full.removeEventListener("change", onChange);
    l.compact.removeEventListener("change", onChange);
  };
  attach(lists);
  // A new text size is a write to the root's style; re-ask at the new heights (the keyboard frame's writes land here too,
  // and change nothing, since the scale is the same).
  const observer =
    typeof MutationObserver === "function"
      ? new MutationObserver(() => {
          const next = dockLists();
          if (next && next !== lists) {
            if (lists) detach(lists);
            lists = next;
            attach(lists);
          }
          onChange();
        })
      : null;
  observer?.observe(document.documentElement, { attributes: true, attributeFilter: ["style"] });
  return () => {
    observer?.disconnect();
    if (lists) detach(lists);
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
