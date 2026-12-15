import { useEffect, useRef } from "react";

import { classifyApiError } from "../api/classifyError";
import { reportUnexpected, type UnexpectedSource } from "./reportUnexpected";
import type { ReportSource } from "./reportSources";

/**
 * A failed query's report and its request id, written once: reports `{ source, op }` through `reportUnexpected` each
 * time the query's error object changes (a refetch that fails again reports again; a re-render does not), and
 * returns the request id while the query has an error, else null. `source` and `op` are static strings (06.1 AC35).
 *
 * Refactor 2 PR 3b §4.3: a feature whose rule is its own (routines, exercises, Hevy) passes its reporter as `report`,
 * which is called as `report(op, error)` instead of the shared one. `source` is still required, so the scan
 * (`reportUnexpected.test.ts`) can read the pair; it is the reporter's own source. The reporter is read when the error
 * changes, so a new function each render does not report again.
 */
export function useReportedFailure(query: { readonly error: unknown }, source: UnexpectedSource, op: string): { requestId: string | null };
export function useReportedFailure<Op extends string>(
  query: { readonly error: unknown },
  source: ReportSource,
  op: Op,
  report: (op: Op, error: unknown) => void,
): { requestId: string | null };
export function useReportedFailure<Op extends string>(
  query: { readonly error: unknown },
  source: ReportSource,
  op: Op,
  report?: (op: Op, error: unknown) => void,
): { requestId: string | null } {
  const { error } = query;
  const reporter = useRef(report);
  reporter.current = report;
  useEffect(() => {
    if (!error) return;
    if (reporter.current) reporter.current(op, error);
    // Without a reporter the first overload holds: the source is one of the shared reporter's.
    else reportUnexpected(source as UnexpectedSource, op, error);
  }, [error, source, op]);
  return { requestId: error ? classifyApiError(error).requestId : null };
}
