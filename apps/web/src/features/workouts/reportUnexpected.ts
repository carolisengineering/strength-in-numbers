import { makeReporter } from "../../observability/makeReporter";
import { classifyWorkoutError } from "./errors";
import type { FinishOp } from "./outbox/ops";
import type { Operation } from "./sessionErrors";

/** The write operations of §5.8 (and Spec 10.6's section writes) plus the start, all static names. A workout read reports through `observability/useReportedFailure` (refactor PR 6a), and other features report through `observability/reportUnexpected` with their own source. */
export type ReportOp = Operation | "finish" | "update-details" | "change-time" | "start-workout" | "add-section" | "update-section" | "remove-section" | "set-section" | "log-result" | "log-result-edit" | "after-undo" | "finish-listener";

/**
 * Report a failure the lifter cannot act on and we did not predict (Spec 06.1 §9): an unrecognized
 * problem type, or something that is not an `ApiError` at all. Expected failures — the network, the
 * 4xx cases in §5.8, a 5xx — are not reported (06.0 AC19's precedent).
 *
 * The context is two static strings, never the error's detail, never an id (AC35): Spec 13 owns the
 * real seam and the payload sanitizing. The workouts wrapper of `observability/reportUnexpected`: the same rule, with
 * the workout 409 slugs counted as expected, under the `workouts` source.
 */
export const reportUnexpected: (op: ReportOp, error: unknown) => void = makeReporter<ReportOp>(
  "workouts",
  (error, op) => classifyWorkoutError(error, { op }).kind === "unknown",
);

/**
 * Refactor 2 PR 3b §4.3: a refused finish (the outbox's `onFinishFailed`), reported under `finish` by the rule above.
 * A finish blocked by an earlier failed op of its workout (`failure.blockedBy`) carries that op's error, which
 * `onFailed` has already reported, so it is not reported again.
 */
export function reportRefusedFinish(op: FinishOp, error: unknown): void {
  if (op.failure?.blockedBy !== undefined) return;
  reportUnexpected("finish", error);
}
