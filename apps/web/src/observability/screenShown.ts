import type { ScreenName } from "@sin/core";

import { formFactor } from "./formFactor";
import { track } from "./track";

/**
 * Spec 13.2 AC24, §6.3: how long a screen takes to show its data after the lifter moves to it. `ScreenClock` notes
 * each location as it renders (before the new screen does), and the screen's `useScreenShown` marks it ready; the
 * time to the next frame after that is one `screen_shown`. Never the page load's first screen, a wait the tab spent
 * hidden, a move away before ready, or one over `SCREEN_SHOWN_MAX_MS`. React-free.
 */
export const SCREEN_SHOWN_MAX_MS = 60_000;

type NavigationKind = "PUSH" | "POP" | "REPLACE";

let pageLoadSeen = false;
let listening = false;
let pending: { key: string; pathname: string; start: number } | null = null;
// The location `ScreenClock` last noted: a re-render notes the same key again, which changes nothing.
let current: { key: string; pathname: string } | null = null;
// The page load lasts through its redirects (`/callback` → `/app` → `/app/workouts`), until the first PUSH or POP.
let inPageLoad = false;
// A start was tapped: the replace it may lead to (a routine's Start goes to `/app/workouts`) is not timed.
let skipNextReplace = false;
const seen = new Set<string>();
const scheduled = new Set<string>();

function listenForHide(): void {
  if (listening || typeof document === "undefined") return;
  listening = true;
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") pending = null;
  });
}

/** A location as the router has it; idempotent per key, so a re-render notes nothing new. */
export function noteLocation(key: string, pathname: string, type: NavigationKind): void {
  if (current?.key === key) return;
  const previous = current;
  current = { key, pathname };
  listenForHide();
  // Back or Forward to an entry seen before: never timed again, and the wait for the screen just left is over.
  if (seen.has(key)) {
    pending = null;
    return;
  }
  seen.add(key);
  const skipReplace = skipNextReplace;
  skipNextReplace = false;
  if (!pageLoadSeen) {
    pageLoadSeen = true;
    inPageLoad = true;
    return;
  }
  if (type !== "REPLACE") inPageLoad = false;
  else if (inPageLoad || skipReplace) {
    pending = null;
    return;
  }
  // A redirect in place (`replace` to the same path) is still the move that started the wait, or no move at all
  // once that one has been recorded.
  if (type === "REPLACE" && previous?.pathname === pathname) {
    if (pending !== null) pending = { ...pending, key };
    return;
  }
  pending = { key, pathname, start: performance.now() };
}

/** Ends the wait without recording: what follows (a workout started by a tap) is not the screen's showing. */
export function discardPendingScreen(): void {
  pending = null;
  skipNextReplace = true;
}

/** The screen at `key` shows its data: record the time to the next frame, once. */
export function markReady(key: string, screen: ScreenName): void {
  if (pending === null || pending.key !== key || scheduled.has(key)) return;
  scheduled.add(key);
  requestAnimationFrame(() => {
    if (pending === null || pending.key !== key) return;
    const elapsed = performance.now() - pending.start;
    pending = null;
    if (elapsed <= SCREEN_SHOWN_MAX_MS) track("screen_shown", { screen, form: formFactor(), ms: Math.round(elapsed) });
  });
}

/** Test-only: a new page load. */
export function resetScreenClockForTests(): void {
  pageLoadSeen = false;
  pending = null;
  current = null;
  inPageLoad = false;
  skipNextReplace = false;
  seen.clear();
  scheduled.clear();
}
