import { classifyApiError } from "../api/classifyError";
import { reportError } from "./reportError";
import type { ReportSource } from "./reportSources";

/** The features that report through the shared reporter: each the one that owns the operation (minor 823). */
export type UnexpectedSource = Extract<ReportSource, "workouts" | "history" | "records" | "progress" | "exercises">;

/**
 * Report a failure nobody can act on and nobody predicted (Spec 06.1 §9): something `classifyApiError` calls
 * `unknown` (an unrecognized problem, or not an `ApiError` at all). The network, a 401, 404, 422 or 5xx is expected
 * and not reported. The context is two static strings, never the error's detail, never an id (06.1 AC35).
 */
export function reportUnexpected(source: UnexpectedSource, op: string, error: unknown): void {
  if (classifyApiError(error).kind !== "unknown") return;
  reportError(error, { source, op });
}
