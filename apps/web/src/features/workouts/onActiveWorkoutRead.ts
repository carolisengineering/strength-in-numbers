import { matchQuery, type Query, type QueryClient } from "@tanstack/react-query";

import type { WorkoutDetail } from "@sin/core";
import { WORKOUT_KEYS } from "./queries";

/**
 * Refactor 2 PR 7: calls `listener` for each read of the active workout that lands from the server, with what it
 * read (null when no workout is active) and its query. A cache write (`setQueryData`, a `success` marked `manual`)
 * is never heard, nor a failed read or another key. Returns the unsubscribe. Its callers are `watchLandedReads`
 * (#411) and the Workouts screen's hand-back check (minor 1085).
 */
export function onActiveWorkoutRead(
  queryClient: QueryClient,
  listener: (read: WorkoutDetail | null | undefined, query: Query) => void,
): () => void {
  return queryClient.getQueryCache().subscribe((event) => {
    if (event.type !== "updated" || event.action.type !== "success" || event.action.manual) return;
    if (!matchQuery({ queryKey: WORKOUT_KEYS.active, exact: true }, event.query)) return;
    listener(event.query.state.data as WorkoutDetail | null | undefined, event.query);
  });
}
