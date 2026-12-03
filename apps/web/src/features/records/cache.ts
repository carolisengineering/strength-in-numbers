import { hashKey, type InfiniteData, type QueryClient, type QueryKey } from "@tanstack/react-query";
import type { PersonalRecord, WorkoutHistoryResponse } from "@sin/core";
import { EXERCISE_KEYS } from "../exercises/keys";
import { HEVY_KEYS } from "../hevy/keys";
import { HISTORY_KEYS } from "../history/queries";
import { PROGRESS_KEYS } from "../progress/queries";
import { ROUTINE_KEYS } from "../routines/queries";
import { RECORDS_KEYS } from "./queries";

/**
 * The cache effects of a finish (Spec 08.0 §6.1, D7). Called from the provider's finish landing
 * (`workouts/finishLanding.ts`), for every outcome of a finish op — any future path that finishes a
 * workout must call it too.
 *
 * `newRecords` from the finish response seeds the summary's entry (no spinner, no GET). `null` (the
 * recovery path: the response was lost) removes it, so the summary fetches `?workoutId=` instead.
 * Every *other* records query is invalidated — a finish can take a record from an older workout —
 * but not the seeded one: a bare prefix invalidation would mark it stale and refetch it at once.
 */
export function applyFinishedCaches(
  queryClient: QueryClient,
  workoutId: string,
  newRecords: readonly PersonalRecord[] | null,
): void {
  const own = RECORDS_KEYS.forWorkout(workoutId);
  if (newRecords) queryClient.setQueryData<PersonalRecord[]>(own, [...newRecords]);
  else queryClient.removeQueries({ queryKey: own, exact: true });
  invalidateOthers(queryClient, own);
  // Spec 10.5 AC15 / D6: a finish may remove or keep a one-off routine. Always, because on the recovery
  // path the refetched detail already reads `routineIsOneOff: false`, so no flag can gate it.
  void queryClient.invalidateQueries({ queryKey: ROUTINE_KEYS.all });
}

/**
 * Removes the query at exactly `queryKey`, but not while a screen still observes it: then it stays, data and all, and
 * goes when its last observer leaves. A removed query that is still observed is rebuilt and fetched on the screen's
 * next render, so a delete would re-read the workout it just deleted (a 404, and a spinner then Not found) whenever
 * anything re-rendered that screen before the navigation (the browser smoke after #341: the outbox's readers).
 */
export function removeWhenUnobserved(queryClient: QueryClient, queryKey: QueryKey): void {
  const cache = queryClient.getQueryCache();
  const query = cache.find({ queryKey, exact: true });
  if (query === undefined) return;
  if (query.getObserversCount() === 0) {
    cache.remove(query);
    return;
  }
  const unsubscribe = cache.subscribe((event) => {
    if (event.query !== query) return;
    if (event.type === "removed") unsubscribe();
    else if (event.type === "observerRemoved" && query.getObserversCount() === 0) {
      unsubscribe();
      cache.remove(query);
    }
  });
}

/**
 * The cache effects of deleting a finished workout: its records go; another workout may regain one. Its History row
 * also leaves the cached list at once (Spec 17.12 AC18): at desktop widths the list stays mounted beside the summary,
 * and its first row picks the workout the pane opens next, so it must not be the deleted one while the re-read
 * (`invalidateOthers`) is out or after it fails.
 */
export function applyDeletedCaches(queryClient: QueryClient, workoutId: string): void {
  const own = RECORDS_KEYS.forWorkout(workoutId);
  removeWhenUnobserved(queryClient, own);
  // Before the invalidation: a later `setQueryData` would clear its stale flag, and the list wouldn't be re-read.
  const filtered = queryClient.setQueryData<InfiniteData<WorkoutHistoryResponse>>(HISTORY_KEYS.list, (data) =>
    data === undefined ? data : { ...data, pages: data.pages.map((page) => ({ ...page, items: page.items.filter((row) => row.id !== workoutId) })) },
  );
  // Minor 655: a delete that leaves nothing to draw while more workouts follow would show a blank list until the
  // re-read lands, or for good if it fails: start the list over instead. Minors 693, 769: only then, when every loaded
  // page is empty and the last has a next; rows on any loaded page still draw, and a reset would lose the list's scroll
  // position. Empty pages with nothing after them are the empty list, which draws its empty state at once (final review).
  const pages = filtered?.pages ?? [];
  const nothingDrawn = pages.length > 0 && pages.every((page) => page.items.length === 0);
  if (nothingDrawn && pages.at(-1)!.next !== null) void queryClient.resetQueries({ queryKey: HISTORY_KEYS.list });
  invalidateOthers(queryClient, own);
}

/**
 * The cache effects of any successful write to a finished workout (Spec 18.0 AC22): History restarts
 * at page 1 (an edit can move or change rows), every progress series and records family is stale.
 * The workout's own detail is left to the caller (written from a response, or invalidated).
 */
export function applyEditedCaches(queryClient: QueryClient): void {
  void queryClient.resetQueries({ queryKey: HISTORY_KEYS.list });
  void queryClient.invalidateQueries({ queryKey: PROGRESS_KEYS.all });
  void queryClient.invalidateQueries({ queryKey: RECORDS_KEYS.all });
}

/**
 * The cache effects of a Hevy import (Spec 20.1 AC24, §6.10), after the run and again after a successful finish:
 * History restarts at page 1, and every family the import can change is stale. Never the Hevy templates or user,
 * because refetching those sends the key to Hevy.
 */
export function applyImportedCaches(queryClient: QueryClient): void {
  void queryClient.resetQueries({ queryKey: HISTORY_KEYS.list });
  for (const queryKey of [PROGRESS_KEYS.all, RECORDS_KEYS.all, EXERCISE_KEYS.usage, ROUTINE_KEYS.all, HEVY_KEYS.statusAll, HEVY_KEYS.mapping]) {
    void queryClient.invalidateQueries({ queryKey });
  }
}

function invalidateOthers(queryClient: QueryClient, own: readonly unknown[]): void {
  const ownHash = hashKey(own);
  void queryClient.invalidateQueries({ queryKey: HISTORY_KEYS.all });
  // A finished or deleted session changes every chart it appears in (Spec 08.1 AC8).
  void queryClient.invalidateQueries({ queryKey: PROGRESS_KEYS.all });
  void queryClient.invalidateQueries({ queryKey: RECORDS_KEYS.all, predicate: (q) => q.queryHash !== ownHash });
}
