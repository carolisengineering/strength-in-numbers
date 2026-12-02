import { useEffect } from "react";

import { classifyApiError } from "../api/classifyError";
import { reportUnexpected, type ReportSource } from "./reportUnexpected";

/**
 * A failed query's report and its request id, written once: reports `{ source, op }` through `reportUnexpected` each
 * time the query's error object changes (a refetch that fails again reports again; a re-render does not), and
 * returns the request id while the query has an error, else null. `source` and `op` are static strings (06.1 AC35).
 */
export function useReportedFailure<Op extends string>(
  query: { readonly error: unknown },
  source: ReportSource,
  op: Op,
): { requestId: string | null } {
  const { error } = query;
  useEffect(() => {
    if (error) reportUnexpected(source, op, error);
  }, [error, source, op]);
  return { requestId: error ? classifyApiError(error).requestId : null };
}
