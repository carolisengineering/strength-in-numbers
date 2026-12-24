import { DESKTOP_QUERY, resetDesktopListForTests } from "../ui/breakpoints";
import { type DockMode, resetDockListsForTests } from "../ui/dockMode";

/**
 * Spec 17.12: wide-width tests. jsdom's `window.matchMedia` is `undefined`, so every test runs the phone layout by default.
 * `setDesktop(wide)` installs (once) a fake whose `MediaQueryList` for `DESKTOP_QUERY` reports `matches === wide`, and
 * fires `change` to its listeners when a later call flips it (wrap a flip after render in `act`). Any other query
 * never matches. `resetDesktop()` removes the fake again; call it in `afterEach`.
 *
 * Spec 17.9: the same fake answers any `(min-height: Xrem)` query (the dock's two, or the scaled ones Large Text asks), so a
 * desktop test and a dock test compose. `setDockForm(form)` makes the screen exactly that form's height at 100% text
 * (44.25rem, 38.5rem, or 0 for "inline"); `setDockHeight(rem)` sets any height.
 * `resetDockForm()` puts it back to "inline"; `test/setup.ts` calls it after every test. The fake leaves `window` only
 * once both are back to their defaults.
 */

type Listener = (event: MediaQueryListEvent) => void;

let wide = false;
/** The fake screen's height in rem; 0 is "inline" at any text size. */
let heightRem = 0;
const listeners = new Set<Listener>();
/** Listeners on any `(min-height: Xrem)` query, by its text (the dock's literal ones, or scaled for Large Text). */
const dockListeners = new Map<string, Set<Listener>>();
/** jsdom's own `matchMedia` property, put back by `resetDesktop`; `null` while the fake isn't installed. */
let original: PropertyDescriptor | undefined | null = null;

const FORM_HEIGHT: Record<DockMode, number> = { full: 44.25, compact: 38.5, inline: 0 };

function minHeightRem(query: string): number | null {
  const match = /^\(min-height: ([\d.]+)rem\)$/.exec(query);
  return match ? Number(match[1]) : null;
}

function dockMatches(query: string): boolean {
  const min = minHeightRem(query);
  return min !== null && heightRem > 0 && heightRem >= min;
}

function listenersFor(query: string): Set<Listener> | null {
  if (query === DESKTOP_QUERY) return listeners;
  if (minHeightRem(query) === null) return null;
  let set = dockListeners.get(query);
  if (!set) {
    set = new Set();
    dockListeners.set(query, set);
  }
  return set;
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
  if (original === null || wide || heightRem !== 0) return;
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
  setDockHeight(FORM_HEIGHT[next]);
}

/** The fake screen's height in rem, for the Large Text tests (the root's percent scales the dock's heights). */
export function setDockHeight(rem: number): void {
  install();
  if (rem === heightRem) return;
  heightRem = rem;
  for (const [query, set] of dockListeners) {
    for (const listener of [...set]) listener({ matches: dockMatches(query), media: query } as MediaQueryListEvent);
  }
}

export function resetDockForm(): void {
  heightRem = 0;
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
