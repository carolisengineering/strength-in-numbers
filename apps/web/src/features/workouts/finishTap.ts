import { useSyncExternalStore } from "react";

/**
 * Spec 06.7 §6.3: the workout whose Finish tap is in progress on this screen, from the enqueue until the tap has
 * navigated (or the finish was refused). While it is set, the Workouts screen keeps `ActiveSession` mounted instead of
 * the waiting card (AC26), so the tap can open the summary itself — the card is for a finish this screen didn't just tap.
 *
 * Not the provider's `finishWaits`: that covers only the online wait (`FINISH_WAIT_MS`) and decides whether a finish
 * counts as queued. This lasts until the screen has left, offline too.
 */
interface FinishTap {
  workoutId: string;
}
let current: FinishTap | null = null;
const listeners = new Set<() => void>();

const notify = () => {
  for (const listener of [...listeners]) listener();
};

/**
 * Starts a tap and returns what ends it. The returned function ends that tap only (minor 639): it does nothing once the
 * tap has ended or a later one has replaced it, so no screen can end a tap it didn't begin.
 */
export function beginFinishTap(workoutId: string): () => void {
  const tap: FinishTap = { workoutId };
  current = tap;
  notify();
  return () => {
    if (current !== tap) return;
    current = null;
    notify();
  };
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** Is a Finish tap on this workout in progress? Read outside React, by the finish's landing. */
export function isFinishTapping(workoutId: string): boolean {
  return current?.workoutId === workoutId;
}

/** The workout whose Finish tap is in progress, or `null`. */
export function useFinishTap(): string | null {
  return useSyncExternalStore(subscribe, () => current?.workoutId ?? null);
}
