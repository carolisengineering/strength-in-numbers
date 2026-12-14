/**
 * The cache writes the provider's outbox callbacks make when an op syncs (refactor PR 8a). They have their own module
 * so that the provider file exports only components (Fast Refresh, minor 909).
 */
import type { QueryClient } from "@tanstack/react-query";
import type { SetEntry, WorkoutDetail, WorkoutExercise, WorkoutSection } from "@sin/core";
import { reportError } from "../../observability/reportError";
import { withExerciseNotes, withSection, withSectionCleared, withSetRemoved, withSetUpserted } from "./cache";
import type { Outbox } from "./outbox/outbox";
import type { NoteOp, OutboxOp, SectionOp } from "./outbox/ops";
import { project } from "./outbox/project";
import { WORKOUT_KEYS } from "./queries";

/**
 * The one skeleton of a synced write (refactor PR 8a). A read of `/active` already in flight may hold a snapshot
 * from before this write; it would land with the op gone from the outbox and erase the row. So note whether one is in
 * flight, cancel it, and only then write the cache (`write`) and re-overlay what is still queued, reading the outbox
 * inside the updater; re-read if a read was interrupted or `alsoReread` — the same move as `guardedBy`
 * (`readGuard.ts`) for the mutation hooks. Another workout's cached detail is left as it is.
 */
export function writeActiveAndReproject(
  queryClient: QueryClient,
  outbox: Outbox,
  workoutId: string,
  write: (d: WorkoutDetail) => WorkoutDetail,
  alsoReread: boolean,
): void {
  const interrupted = queryClient.isFetching({ queryKey: WORKOUT_KEYS.active }) > 0;
  void queryClient
    .cancelQueries({ queryKey: WORKOUT_KEYS.active })
    .then(() => {
      queryClient.setQueryData<WorkoutDetail | null>(WORKOUT_KEYS.active, (d) =>
        !d || d.id !== workoutId ? d : project(write(d), outbox.getState()).workout,
      );
      if (interrupted || alsoReread) void queryClient.invalidateQueries({ queryKey: WORKOUT_KEYS.active });
    })
    .catch((error: unknown) => reportError(error, { source: "workout-outbox", op: "apply-synced" }));
}

/** Swap a synced op's local row for the server's, then re-overlay what is still queued (AC12). */
export function applySynced(queryClient: QueryClient, outbox: Outbox, op: OutboxOp, row: SetEntry | null): void {
  writeActiveAndReproject(
    queryClient,
    outbox,
    op.workoutId,
    (d) => {
      const next = op.kind === "create" ? withSetRemoved(d, op.target.clientGeneratedId) : d;
      return row ? withSetUpserted(next, row) : next;
    },
    false,
  );
}

/** A synced note: write the server's copy over the optimistic one, then re-overlay what is still queued. `null` = a 404 "done": refetch. */
export function applyNoteSynced(queryClient: QueryClient, outbox: Outbox, op: NoteOp, exercise: WorkoutExercise | null): void {
  writeActiveAndReproject(queryClient, outbox, op.workoutId, (d) => (exercise ? withExerciseNotes(d, exercise) : d), exercise === null);
}

/**
 * Spec 10.7 AC37: a synced timer entry — write the server's section (a `PUT`) or drop the cleared entry (a `204`),
 * then re-overlay what is still queued. A `404` "done" (the section or workout is gone) re-reads `active`.
 */
export function applySectionSynced(queryClient: QueryClient, outbox: Outbox, op: SectionOp, section: WorkoutSection | null, gone: boolean): void {
  writeActiveAndReproject(
    queryClient,
    outbox,
    op.workoutId,
    (d) =>
      section ? withSection(d, section) : gone ? d : withSectionCleared(d, op.sectionId, op.kind === "round" ? { round: op.round } : "result"),
    gone,
  );
}
