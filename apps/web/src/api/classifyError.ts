import { ApiError, type ProblemFieldError } from "./problem";

/** The kinds every feature shares. A 409 is `unknown` here: its slugs belong to the feature that sent the request. */
export type ApiErrorKind = "not-found" | "validation" | "unauthenticated" | "network" | "rate-limited" | "server" | "unknown";

export interface ClassifiedApiError {
  readonly kind: ApiErrorKind;
  readonly requestId: string | null;
  readonly fieldErrors: readonly ProblemFieldError[];
}

const NO_FIELDS: readonly ProblemFieldError[] = [];

const classified = (kind: ApiErrorKind, error?: ApiError): ClassifiedApiError => ({
  kind,
  requestId: error?.requestId ?? null,
  fieldErrors: error?.errors ?? NO_FIELDS,
});

/**
 * Maps any error to one generic kind, by status (and `isNetworkError`), never by the title or detail text, with its
 * request id for the error notice. Never throws. `classifyWorkoutError` is this plus the workout 409 slugs.
 */
export function classifyApiError(error: unknown): ClassifiedApiError {
  if (!(error instanceof ApiError)) return classified("unknown");
  if (error.isNetworkError) return classified("network", error);
  switch (error.status) {
    case 401:
      return classified("unauthenticated", error);
    case 404:
      return classified("not-found", error);
    case 422:
      return classified("validation", error);
    case 429:
      return classified("rate-limited", error);
    default:
      return classified(error.status >= 500 ? "server" : "unknown", error);
  }
}
