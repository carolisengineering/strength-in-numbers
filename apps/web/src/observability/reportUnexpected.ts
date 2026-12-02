import { classifyApiError } from "../api/classifyError";
import { reportError } from "./reportError";

/** The feature a report names as its source: the one that owns the operation (minor 823). */
export type ReportSource = "workouts" | "history" | "records" | "progress" | "exercises";

/**
 * Report a failure nobody can act on and nobody predicted (Spec 06.1 §9): something `classifyApiError` calls
 * `unknown` (an unrecognised problem, or not an `ApiError` at all). The network, a 401, 404, 422 or 5xx is expected
 * and not reported. The context is two static strings, never the error's detail, never an id (06.1 AC35).
 */
export function reportUnexpected<Op extends string>(source: ReportSource, op: Op, error: unknown): void {
  if (classifyApiError(error).kind !== "unknown") return;
  reportError(error, { source, op });
}
