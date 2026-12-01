import { reportError } from "../../observability/reportError";
import { classifyWorkoutError } from "./errors";
import type { Operation } from "./sessionErrors";

/** The write operations of §5.8 (and Spec 10.6's section writes) plus the reads (including Spec 08.0's history and records, Spec 08.1's progress list and series) and the start, all static names. */
export type ReportOp = Operation | "finish" | "update-details" | "change-time" | "start-workout" | "load-active" | "load-workout" | "load-history" | "load-records" | "load-progress-list" | "load-progress-series" | "load-exercise-usage" | "update-exercise" | "fork-exercise" | "delete-exercise" | "load-exercise-routines" | "add-section" | "update-section" | "remove-section" | "set-section" | "log-result" | "log-result-edit";

/**
 * Report a failure the lifter cannot act on and we did not predict (Spec 06.1 §9): an unrecognised
 * problem type, or something that is not an `ApiError` at all. Expected failures — the network, the
 * 4xx cases in §5.8, a 5xx — are not reported (06.0 AC19's precedent).
 *
 * The context is two static strings, never the error's detail, never an id (AC35): Spec 13 owns the
 * real seam and the payload sanitising. The source is the feature that owns the operation (`SOURCE_OF`, minor 823).
 */
export function reportUnexpected(op: ReportOp, error: unknown): void {
  if (classifyWorkoutError(error, { op }).kind !== "unknown") return;
  reportError(error, { source: SOURCE_OF[op] ?? "workouts", op });
}

/** The feature a report names as its source. */
export type ReportSource = "workouts" | "history" | "records" | "progress" | "exercises";

/** The operations other features own; every other one is the workouts feature's own. */
export const SOURCE_OF: Readonly<Partial<Record<ReportOp, ReportSource>>> = {
  "load-history": "history",
  "load-records": "records",
  "load-progress-list": "progress",
  "load-progress-series": "progress",
  "load-exercise-usage": "exercises",
  "update-exercise": "exercises",
  "fork-exercise": "exercises",
  "delete-exercise": "exercises",
  "load-exercise-routines": "exercises",
};
