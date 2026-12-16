import type { QueryClient } from "@tanstack/react-query";

import { reportError } from "../../observability/reportError";
import { onActiveWorkoutRead } from "./onActiveWorkoutRead";
import { opsGoneFrom, type OutboxOp } from "./outbox/ops";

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
 *
 * Minor 1053: the listener runs inside the query's `setData`, so a throw while letting ops go (from `opsGoneFrom`,
 * `discard` or its `onDiscarded`) would fail a good read; it is reported instead, and the read stays good. Each discard
 * is guarded on its own (minor 1134), so one that throws never keeps the rest from going.
 */
export function watchLandedReads(queryClient: QueryClient, outbox: LandedReadsOutbox): () => void {
  return onActiveWorkoutRead(queryClient, (read) => {
    if (!read) return;
    const report = (error: unknown): void => {
      reportError(error, { source: "workouts", op: "landed-reads" });
    };
    let gone: readonly string[];
    try {
      gone = opsGoneFrom(read, outbox.getState());
    } catch (error) {
      report(error);
      return;
    }
    for (const id of gone) {
      try {
        outbox.discard(id);
      } catch (error) {
        report(error); // minor 1134: the next op is still let go
      }
    }
  });
}
