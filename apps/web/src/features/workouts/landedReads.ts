import { matchQuery, type QueryClient } from "@tanstack/react-query";

import type { WorkoutDetail } from "@sin/core";
import { opsGoneFrom, type OutboxOp } from "./outbox/ops";
import { WORKOUT_KEYS } from "./queries";

/** The part of the `Outbox` the watcher uses. */
export interface LandedReadsOutbox {
  getState(): { ops: readonly OutboxOp[] };
  discard(opId: string): void;
}

/**
 * #411 (BL-35): every read of the live workout that lands from the server lets go the failed `404` set and note ops
 * whose exercise it no longer lists (`opsGoneFrom`; never while a finish waits, Spec 06.7 AC6). A single re-read after
 * the `404` was not enough: a set landing meanwhile cancels that read and writes the cache itself, and a check on that
 * copy still saw the exercise. A cache write (`setQueryData`, a `success` marked `manual`) never decides. A failed op
 * stored before a reload is let go by the first read after it. Returns the unsubscribe.
 */
export function watchLandedReads(queryClient: QueryClient, outbox: LandedReadsOutbox): () => void {
  return queryClient.getQueryCache().subscribe((event) => {
    if (event.type !== "updated" || event.action.type !== "success" || event.action.manual) return;
    if (!matchQuery({ queryKey: WORKOUT_KEYS.active, exact: true }, event.query)) return;
    const read = event.query.state.data as WorkoutDetail | null | undefined;
    if (!read) return;
    for (const id of opsGoneFrom(read, outbox.getState())) outbox.discard(id);
  });
}
