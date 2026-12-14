import { ApiError, type ProblemFieldError } from "../../api";
import { classifyApiError } from "../../api/classifyError";

export type WorkoutErrorKind =
  | "not-found"
  | "workout-in-progress-exists"
  | "workout-finished"
  /** Spec 07.4 / 18.0 AC18: a delete on a finished workout would leave it with no sets. */
  | "workout-would-be-empty"
  | "incomplete-working-sets"
  | "exercise-retired"
  /** Spec 09.4 / 10.6 AC13: a ninth section on a workout. */
  | "workout-section-limit"
  /** Spec 09.5 AC13 / 10.7 AC18: a timer change over round times the screen didn't know about (no `discardResult`). */
  | "section-result-exists"
  /** Spec 10.7 AC25, minor 329: another device changed the section's timer; expected, so never reported (minor 540). */
  | "section-timer-mismatch"
  | "validation"
  | "unauthenticated"
  | "network"
  /** Refactor 2 PR 3a §3.3: the shared classifier's 429; no screen words it apart from `unknown`. */
  | "rate-limited"
  | "server"
  | "unknown";

export type FieldError = ProblemFieldError;

export interface ClassifiedError {
  readonly kind: WorkoutErrorKind;
  readonly requestId: string | null;
  readonly fieldErrors: readonly FieldError[];
  /** The operation the caller named (a static string, safe for a `reportError` tag), or null. */
  readonly op: string | null;
}

/** The workout 409 slugs (Spec 06.1 §5.8 and after); any other 409 is `unknown`. */
const WORKOUT_CONFLICTS: ReadonlySet<string> = new Set<WorkoutErrorKind>([
  "workout-in-progress-exists",
  "workout-finished",
  "workout-would-be-empty",
  "incomplete-working-sets",
  "exercise-retired",
  "workout-section-limit",
  "section-result-exists",
  "section-timer-mismatch",
]);

/**
 * Maps every error the workout screen can meet to one kind (Spec 06.1 §5.8): `classifyApiError`'s generic kinds, plus
 * the workout 409 slugs. The problem slug (`ApiError.type`) decides a 409 — never the title or detail text. Never throws.
 */
export function classifyWorkoutError(error: unknown, context?: { op: string }): ClassifiedError {
  const op = context?.op ?? null;
  if (error instanceof ApiError && !error.isNetworkError && error.status === 409 && WORKOUT_CONFLICTS.has(error.type)) {
    return { kind: error.type as WorkoutErrorKind, op, requestId: error.requestId, fieldErrors: error.errors };
  }
  return { ...classifyApiError(error), op };
}

/**
 * The workout is gone (its detail answers 404): the one rule the edit screen's vanished view and its section re-read
 * both use (minor 67).
 */
export function isWorkoutGone(error: unknown): boolean {
  return classifyWorkoutError(error, { op: "load-workout" }).kind === "not-found";
}
