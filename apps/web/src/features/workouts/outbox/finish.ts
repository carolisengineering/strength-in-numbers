import type { WorkoutDetail } from "@sin/core";
import type { RefusedKind } from "../refusedDetail";
import { isFinishOp, type FinishOp, type OpFailure, type OutboxOp } from "./ops";

/**
 * Spec 06.7 §3, D7: how long the Finish tap waits for its op to land before it says "saved on this phone". Shorter
 * than `SEND_TIMEOUT_MS` on purpose: the request is not canceled when the wait ends, and a late landing still shows.
 */
export const FINISH_WAIT_MS = 8_000;

/** The workout's waiting (queued or sending) finish op, if any; a failed one is a refusal, never applied (AC19). */
export function waitingFinishOf(workoutId: string, ops: readonly OutboxOp[]): FinishOp | undefined {
  return ops.find((o): o is FinishOp => isFinishOp(o) && o.workoutId === workoutId && o.status !== "failed");
}

/**
 * The first finish op in queue order, in any status: the workout's, or any workout's with no id. `useWaitingFinish`'s
 * and the outbox's reader of any status, beside `waitingFinishOf` (minor 635).
 */
export function finishOpOf(ops: readonly OutboxOp[], workoutId?: string): FinishOp | undefined {
  return ops.find((o): o is FinishOp => isFinishOp(o) && (workoutId === undefined || o.workoutId === workoutId));
}

/**
 * Spec 06.7 §6.2, AC16: the finished copy of a workout whose finish is waiting — what the server's finish will
 * return. Only `QueuedWorkoutClient.getById` calls it: `["workouts","active"]` never holds an unsent finish (D4).
 */
export function withQueuedFinish(workout: WorkoutDetail, ops: readonly OutboxOp[]): WorkoutDetail {
  const op = waitingFinishOf(workout.id, ops);
  return op ? finishedCopy(workout, op.body.endedAt) : workout;
}

/**
 * What the server's finish makes of `workout`, ended at `endedAt`: it clears the live-only `plannedDurationSeconds`
 * (Spec 07.4), turns off `routineIsOneOff` (the finish removes a one-off, or keeps it as a routine, Spec 09.3), and pulls
 * each set's `completedAt` into `[startedAt, endedAt]` as the finish's `clampSetTimes` does. Shared by the queued finish
 * and the landing's detail built from the active copy (minor 628). Pure.
 */
export function finishedCopy(workout: WorkoutDetail, endedAt: string): WorkoutDetail {
  const start = Date.parse(workout.startedAt);
  const end = Date.parse(endedAt);
  const clamp = (at: string | null): string | null => {
    if (at === null) return null;
    const t = Date.parse(at);
    if (t < start) return workout.startedAt;
    if (t > end) return endedAt;
    return at;
  };
  return {
    ...workout,
    endedAt,
    plannedDurationSeconds: null,
    routineIsOneOff: false,
    exercises: workout.exercises.map((e) => ({ ...e, sets: e.sets.map((s) => ({ ...s, completedAt: clamp(s.completedAt) })) })),
  };
}

/**
 * Spec 06.7 AC29: why a refused finish was refused, as the banner reads it. `failedSetCount` counts refused sets: a
 * finish blocked by another op is `blocked` only while a refused set is left to point at (minor 621).
 */
export function finishRefusal(op: FinishOp, failedSetCount: number): RefusedKind {
  const failure = op.failure;
  if (failure?.blockedBy !== undefined) return failedSetCount > 0 ? "blocked" : "other"; // a note or timer entry, or discarded
  if (failure?.status === 409 && failure.type === "incomplete-working-sets") return "incomplete";
  if (failure?.status === 422) return "clock";
  return "other";
}

/**
 * A 404 that was the finish's own answer: a finish blocked by a write that got a 404 inherits the status
 * (`blockedBy`), and that workout is still live (code review on 06.7).
 */
export function isOwnNotFound(failure: OpFailure | undefined): boolean {
  return failure?.status === 404 && failure.blockedBy === undefined;
}
