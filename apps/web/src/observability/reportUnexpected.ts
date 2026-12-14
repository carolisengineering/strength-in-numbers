import { classifyApiError } from "../api/classifyError";
import { makeReporter } from "./makeReporter";
import type { ReportSource } from "./reportSources";

/** The features that report through the shared reporter: each the one that owns the operation (minor 823). */
export type UnexpectedSource = Extract<ReportSource, "workouts" | "history" | "records" | "progress" | "exercises">;

/**
 * Report a failure nobody can act on and nobody predicted (Spec 06.1 §9): something `classifyApiError` calls
 * `unknown` (an unrecognized problem, or not an `ApiError` at all). The network, a 401, 404, 422 or 5xx is expected
 * and not reported. The context is two static strings, never the error's detail, never an id (06.1 AC35).
 */
export function reportUnexpected(source: UnexpectedSource, op: string, error: unknown): void {
  REPORTERS[source](op, error);
}

const isUnknown = (error: unknown): boolean => classifyApiError(error).kind === "unknown";

/** One reporter per source (refactor 2 PR 3a §3.4), each with the shared rule. */
const REPORTERS: Readonly<Record<UnexpectedSource, (op: string, error: unknown) => void>> = {
  workouts: makeReporter("workouts", isUnknown),
  history: makeReporter("history", isUnknown),
  records: makeReporter("records", isUnknown),
  progress: makeReporter("progress", isUnknown),
  exercises: makeReporter("exercises", isUnknown),
};
