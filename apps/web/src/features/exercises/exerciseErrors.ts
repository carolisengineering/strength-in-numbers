import { classifyApiError } from "../../api/classifyError";
import { makeReporter } from "../../observability/makeReporter";
import { ApiError } from "../../api/problem";
import { EXERCISE_LIMIT_MESSAGE } from "../catalog/fieldErrors";
import { EXERCISES_COPY } from "./messages";

/** The exercises feature's report operations, all static names (the source is `"exercises"`). */
export type ExercisesOp = "load-exercise-usage" | "update-exercise" | "fork-exercise" | "delete-exercise" | "load-exercise-routines";

export type ExerciseErrorKind =
  | "type-locked"
  | "limit"
  | "gone"
  | "built-in"
  | "validation"
  | "network"
  | "rate-limited"
  | "unauthenticated"
  | "server"
  | "unknown";

/**
 * An edit, copy or delete failure (Spec 18.2 AC42, AC45), keyed on status and slug, never on the server's text.
 * A 5xx is expected (not reported), as in 08.1; only `unknown` reaches `reportUnexpected`.
 */
export function classifyExerciseError(error: unknown): ExerciseErrorKind {
  if (error instanceof ApiError && !error.isNetworkError) {
    const { status, type } = error;
    if (status === 409 && type === "exercise-type-locked") return "type-locked";
    if (status === 409 && type === "exercise-limit-reached") return "limit";
    if (status === 409 && type === "exercise-retired") return "gone";
    if ((status === 409 && type === "exercise-immutable-use-fork") || (status === 403 && type === "exercise-immutable")) return "built-in";
  }
  // Refactor 2 PR 3a §3.3: everything else is the shared kind, a 404 read as gone.
  const { kind } = classifyApiError(error);
  return kind === "not-found" ? "gone" : kind;
}

/** Report what the exercises feature did not predict: only an `unknown` kind (refactor 2 PR 3a §3.4). */
export const reportExerciseUnexpected: (op: ExercisesOp, error: unknown) => void = makeReporter<ExercisesOp>(
  "exercises",
  (error) => classifyExerciseError(error) === "unknown",
);

/** The static text for a failure; `null` for `unauthenticated` (`onAuthLost` has started the logout). */
export function exerciseErrorMessage(kind: ExerciseErrorKind, op: "update" | "fork" | "delete"): string | null {
  switch (kind) {
    case "gone":
      return op === "fork" ? EXERCISES_COPY.forkGone : EXERCISES_COPY.alreadyDeleted;
    case "limit":
      return EXERCISE_LIMIT_MESSAGE;
    case "built-in":
      return op === "delete" ? EXERCISES_COPY.builtInCantDelete : EXERCISES_COPY.builtInCantEdit;
    case "network":
      return EXERCISES_COPY.offline;
    case "rate-limited":
      return EXERCISES_COPY.tooFast;
    case "unauthenticated":
      return null;
    default:
      return EXERCISES_COPY.couldntSave;
  }
}
