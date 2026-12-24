import { DESKTOP_QUERY, resetDesktopListForTests } from "../ui/breakpoints";
import { DOCK_COMPACT_QUERY, DOCK_FULL_QUERY, type DockMode, resetDockListsForTests } from "../ui/dockMode";

/**
 * Spec 17.12: wide-width tests. jsdom's `window.matchMedia` is `undefined`, so every test runs the phone layout by default.
 * `setDesktop(wide)` installs (once) a fake whose `MediaQueryList` for `DESKTOP_QUERY` reports `matches === wide`, and
 * fires `change` to its listeners when a later call flips it (wrap a flip after render in `act`). Any other query
 * never matches. `resetDesktop()` removes the fake again; call it in `afterEach`.
 *
 * Spec 17.9: the same fake answers the two dock queries, so a desktop test and a dock test compose. `setDockForm(form)`
 * makes the screen that tall: "full" matches both, "compact" only `DOCK_COMPACT_QUERY`, "inline" neither.
 * `resetDockForm()` puts it back to "inline"; `test/setup.ts` calls it after every test. The fake leaves `window` only
 * once both are back to their defaults.
 */

type Listener = (event: MediaQueryListEvent) => void;

let wide = false;
let dock: DockMode = "inline";
const listeners = new Set<Listener>();
const dockListeners = new Map<string, Set<Listener>>([
  [DOCK_FULL_QUERY, new Set()],
  [DOCK_COMPACT_QUERY, new Set()],
]);
/** jsdom's own `matchMedia` property, put back by `resetDesktop`; `null` while the fake isn't installed. */
let original: PropertyDescriptor | undefined | null = null;

function dockMatches(query: string): boolean {
  if (query === DOCK_FULL_QUERY) return dock === "full";
  if (query === DOCK_COMPACT_QUERY) return dock !== "inline";
  return false;
}

function listenersFor(query: string): Set<Listener> | null {
  return query === DESKTOP_QUERY ? listeners : (dockListeners.get(query) ?? null);
}

function mediaQueryList(query: string): MediaQueryList {
  const desktop = query === DESKTOP_QUERY;
  const own = listenersFor(query);
  const list = {
    get matches() {
      return desktop ? wide : dockMatches(query);
    },
    media: query,
    onchange: null,
    addEventListener(_type: string, listener: Listener) {
      own?.add(listener);
    },
    removeEventListener(_type: string, listener: Listener) {
      own?.delete(listener);
    },
    addListener(listener: Listener) {
      own?.add(listener);
    },
    removeListener(listener: Listener) {
      own?.delete(listener);
    },
    dispatchEvent: () => false,
  };
  return list as unknown as MediaQueryList;
}

function install(): void {
  if (original !== null) return;
  original = Object.getOwnPropertyDescriptor(window, "matchMedia");
  Object.defineProperty(window, "matchMedia", { configurable: true, writable: true, value: mediaQueryList });
}

function uninstallIfIdle(): void {
  if (original === null || wide || dock !== "inline") return;
  if (original) Object.defineProperty(window, "matchMedia", original);
  else delete (window as { matchMedia?: unknown }).matchMedia;
  original = null;
}

export function setDesktop(next: boolean): void {
  install();
  if (next === wide) return;
  wide = next;
  for (const listener of [...listeners]) listener({ matches: wide, media: DESKTOP_QUERY } as MediaQueryListEvent);
}

export function resetDesktop(): void {
  wide = false;
  listeners.clear();
  resetDesktopListForTests(); // minor 1280: before the return below, so a fake installed by hand is read again too
  uninstallIfIdle();
}

export function setDockForm(next: DockMode): void {
  install();
  if (next === dock) return;
  dock = next;
  for (const [query, set] of dockListeners) {
    for (const listener of [...set]) listener({ matches: dockMatches(query), media: query } as MediaQueryListEvent);
  }
}

export function resetDockForm(): void {
  dock = "inline";
  for (const set of dockListeners.values()) set.clear();
  resetDockListsForTests();
  uninstallIfIdle();
}

/** How many listeners are on the desktop query now (a hook that unmounts must leave none). */
export function desktopListenerCount(): number {
  return listeners.size;
}

/** How many listeners are on the two dock queries now. */
export function dockListenerCount(): number {
  let n = 0;
  for (const set of dockListeners.values()) n += set.size;
  return n;
}
