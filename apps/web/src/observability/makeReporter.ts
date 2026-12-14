import { reportError } from "./reportError";
import type { ReportSource } from "./reportSources";

/**
 * Refactor 2 PR 3a §3.4 — one reporter per feature: `reportError(error, { source, op })` exactly when the feature's
 * predicate says nobody predicted the failure. A predicate that throws counts as yes, so a broken rule is reported
 * rather than lost; the reporter itself never throws. React-free.
 */
export function makeReporter<Op extends string>(
  source: ReportSource,
  shouldReport: (error: unknown, op: Op) => boolean,
): (op: Op, error: unknown) => void {
  return (op, error) => {
    let report: boolean;
    try {
      report = shouldReport(error, op);
    } catch {
      report = true;
    }
    if (report) reportError(error, { source, op });
  };
}
