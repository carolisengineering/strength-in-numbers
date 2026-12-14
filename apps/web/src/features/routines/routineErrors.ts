import { ApiError, type ProblemFieldError } from "../../api";
import { classifyApiError } from "../../api/classifyError";
import type { Draft } from "./routineDraft";
import { issueForPath, splitPath, type DraftIssue, type PlanKeys } from "./validateDraft";

/** A 422's `errors[]` mapped onto the draft that was sent (Spec 10.2 AC8): item fields, plan rows, or unmatched. */
export function serverIssuesFor(
  fieldErrors: readonly ProblemFieldError[],
  draft: Draft,
): { issues: DraftIssue[]; unmatched: boolean } {
  const keys = draft.items.map((i) => i.key);
  const planKeys: PlanKeys = draft.items.map((i) => (i.plan === null ? null : i.plan.map((r) => r.key)));
  const mapped = fieldErrors.map((e) => issueForPath(splitPath(e.path), keys, planKeys, draft.sections.map((s) => s.key), e.message));
  return { issues: mapped.filter((i): i is DraftIssue => i !== null), unmatched: mapped.some((i) => i === null) };
}

export type RoutineErrorKind =
  | "name-taken"
  | "limit"
  | "retired"
  | "validation"
  | "not-found"
  | "rate-limited"
  | "network"
  | "unauthenticated"
  | "server"
  | "unknown";

export interface ClassifiedRoutineError {
  readonly kind: RoutineErrorKind;
  readonly requestId: string | null;
  readonly fieldErrors: readonly ProblemFieldError[];
  /** For `retired`: the indexes named by `items.<i>.exerciseId` paths, in the submitted payload. */
  readonly retiredIndexes: readonly number[];
}

const RETIRED_PATH = /^items\.(\d+)\.exerciseId$/;
const NONE: readonly never[] = [];

function result(kind: RoutineErrorKind, error?: ApiError, retiredIndexes: readonly number[] = NONE): ClassifiedRoutineError {
  return { kind, requestId: error?.requestId ?? null, fieldErrors: error?.errors ?? NONE, retiredIndexes };
}

/**
 * Routine reads/writes → one kind (Spec 10.0 AC11, D12). Keyed on `status` and the problem slug, never
 * on title or detail text. Never throws. The start path keeps `classifyWorkoutError` (§5.6).
 */
export function classifyRoutineError(error: unknown): ClassifiedRoutineError {
  if (error instanceof ApiError && !error.isNetworkError && error.status === 409) {
    switch (error.type) {
      case "routine-name-taken":
        return result("name-taken", error);
      case "routine-limit":
        return result("limit", error);
      case "exercise-retired": {
        const indexes = error.errors.flatMap((e) => {
          const match = RETIRED_PATH.exec(e.path);
          return match ? [Number(match[1])] : [];
        });
        return result("retired", error, indexes);
      }
    }
  }
  // Refactor 2 PR 3a §3.3: everything else is the shared kind.
  return { ...classifyApiError(error), retiredIndexes: NONE };
}
