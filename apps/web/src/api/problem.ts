/**
 * RFC 9457 `application/problem+json` parsing + the typed `ApiError` the API
 * client throws (Spec 04.0 §6.4, AC11). React-free, DOM-free (Q13).
 *
 * The API's wire contract (`apps/api/src/errors/problem.ts`):
 *
 *   Content-Type: application/problem+json
 *   {
 *     type:     "https://strengthinnumbers.app/problems/<slug>",
 *     title:    string,
 *     status:   number,
 *     detail:   string,          // fixed, generic, value-free
 *     instance: string,          // the request id the API accepted
 *     errors?:  Array<{ path: string; message: string }>   // 422 only, value-free
 *   }
 *
 * `ApiError.type` is stored as the slug (last path segment of `type`); the raw
 * value is kept on `typeUrl`.
 */

export interface ProblemFieldError {
  readonly path: string;
  readonly message: string;
}

export interface Problem {
  readonly type: string;
  readonly title: string;
  readonly status: number;
  readonly detail: string;
  readonly instance: string | undefined;
  readonly errors: readonly ProblemFieldError[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

function coerceFieldErrors(value: unknown): ProblemFieldError[] {
  if (!Array.isArray(value)) return [];
  const out: ProblemFieldError[] = [];
  for (const entry of value) {
    if (
      isRecord(entry) &&
      typeof entry["path"] === "string" &&
      typeof entry["message"] === "string"
    ) {
      out.push({ path: entry["path"], message: entry["message"] });
    }
  }
  return out;
}

/**
 * Parse a decoded JSON body as an RFC 9457 problem. Returns `null` when the body
 * is not object-shaped or carries none of `status` / `title` / `type` — the
 * caller then builds a generic error. Never throws.
 */
export function parseProblem(
  body: unknown,
  fallbackStatus: number,
): Problem | null {
  if (!isRecord(body)) return null;

  const looksLikeProblem =
    typeof body["status"] === "number" ||
    typeof body["title"] === "string" ||
    typeof body["type"] === "string";
  if (!looksLikeProblem) return null;

  return {
    type: typeof body["type"] === "string" ? body["type"] : "about:blank",
    title: typeof body["title"] === "string" ? body["title"] : "Request failed",
    status:
      typeof body["status"] === "number" ? body["status"] : fallbackStatus,
    detail: typeof body["detail"] === "string" ? body["detail"] : "",
    instance:
      typeof body["instance"] === "string" ? body["instance"] : undefined,
    errors: coerceFieldErrors(body["errors"]),
  };
}

/** The API's problem-type base (`apps/api/src/errors/problem.ts`'s `PROBLEM_BASE_URL`); a type under it is the app's own. */
export const PROBLEM_BASE = "https://strengthinnumbers.app/problems/";

/** A problem `type` URL → its slug (last path-ish segment). Spec 04.0 §6.4. */
export function slugFromType(type: string): string {
  if (type === "" || type === "about:blank") return "about:blank";
  const withoutScheme = type.includes("://")
    ? type.slice(type.indexOf("://") + 3)
    : type;
  const path = withoutScheme.split(/[?#]/)[0] ?? withoutScheme;
  const segments = path.split("/").filter((s) => s.length > 0);
  return segments.at(-1) ?? type;
}

const RETRY_AFTER_CAP_MS = 5 * 60 * 1000;

/** Spec 05.2 §6.7 — `Retry-After` as delta-seconds only (an HTTP-date or
 * anything else → null), in ms, capped at 5 minutes. */
export function parseRetryAfter(value: string | null): number | null {
  if (value === null || !/^\d+$/.test(value.trim())) return null;
  return Math.min(Number(value.trim()) * 1000, RETRY_AFTER_CAP_MS);
}

/** The title of the error a lost session (no token) rejects with; status 0, not a network error. */
export const SESSION_EXPIRED_TITLE = "Session expired";
/** The title of `ApiError.timedOut`, which `isTimedOut()` reads (minor 1059). */
export const TIMED_OUT_TITLE = "Timed out";

export interface ApiErrorInit {
  readonly status: number;
  readonly type: string;
  readonly title: string;
  readonly detail?: string;
  readonly instance?: string;
  readonly errors?: readonly ProblemFieldError[];
  readonly requestId: string;
  readonly isNetworkError?: boolean;
  readonly retryAfterMs?: number | null;
  readonly cause?: unknown;
}

/**
 * The single error type every `apiClient` call rejects with. UI code branches on
 * `status` / `type` / the `isX()` predicates; `requestId` is shown on error
 * screens for support correlation.
 */
export class ApiError extends Error {
  override readonly name = "ApiError";

  readonly status: number;
  /** Slug — last path segment of the problem `type`, e.g. `"invalid-token"`. */
  readonly type: string;
  /** The raw problem `type` value: a URL, or `"about:blank"`. */
  readonly typeUrl: string;
  readonly title: string;
  readonly detail: string;
  readonly instance: string | undefined;
  readonly errors: readonly ProblemFieldError[];
  readonly requestId: string;
  readonly isNetworkError: boolean;
  /** Spec 05.2 — the response's `Retry-After`, in ms; null when absent or unparsable. */
  readonly retryAfterMs: number | null;

  constructor(init: ApiErrorInit) {
    super(
      `${init.status} ${init.title}`,
      init.cause !== undefined ? { cause: init.cause } : undefined,
    );
    this.status = init.status;
    this.typeUrl = init.type;
    this.type = slugFromType(init.type);
    this.title = init.title;
    this.detail = init.detail ?? "";
    this.instance = init.instance;
    this.errors = init.errors ?? [];
    this.requestId = init.requestId;
    this.isNetworkError = init.isNetworkError ?? false;
    this.retryAfterMs = init.retryAfterMs ?? null;
  }

  /** `422 validation-error`. */
  isValidation(): boolean {
    return this.status === 422;
  }

  /** The lost-session failure (`ApiError.sessionExpired`): status 0, not a network error, known by its title. */
  isSessionExpired(): boolean {
    return this.status === 0 && !this.isNetworkError && this.title === SESSION_EXPIRED_TITLE;
  }

  /** A request the caller gave up on after its own time limit (`ApiError.timedOut`): a network error, known by its title. */
  isTimedOut(): boolean {
    return this.status === 0 && this.isNetworkError && this.title === TIMED_OUT_TITLE;
  }

  static fromProblem(problem: Problem, requestId: string, retryAfterMs: number | null = null): ApiError {
    return new ApiError({
      status: problem.status,
      type: problem.type,
      title: problem.title,
      detail: problem.detail,
      instance: problem.instance,
      errors: problem.errors,
      requestId,
      isNetworkError: false,
      retryAfterMs,
    });
  }

  /** A `fetch` rejection: DNS, offline, TLS, CORS, dropped connection. */
  static network(requestId: string, cause: unknown): ApiError {
    return new ApiError({
      status: 0,
      type: "about:blank",
      title: "Network error",
      detail: "The request could not reach the server.",
      requestId,
      isNetworkError: true,
      cause,
    });
  }

  /**
   * A request the caller stopped waiting for (the regroup queue's `REGROUP_SAVE_LIMIT_MS`, #399): still a network error,
   * so it is classified and handled as one, but with no request id, because the aborted request's own id isn't known
   * and a made-up one would point at nothing (minor 1059).
   */
  static timedOut(cause: unknown): ApiError {
    return new ApiError({
      status: 0,
      type: "about:blank",
      title: TIMED_OUT_TITLE,
      detail: "The request took too long to answer.",
      requestId: "",
      isNetworkError: true,
      cause,
    });
  }

  /** No access token could be had: a lost session (`createApiClient`'s token step, AC12). */
  static sessionExpired(requestId: string, cause: unknown): ApiError {
    return new ApiError({
      status: 0,
      type: "about:blank",
      title: SESSION_EXPIRED_TITLE,
      detail: "Could not obtain an access token.",
      requestId,
      isNetworkError: false,
      cause,
    });
  }

  /** A request body `JSON.stringify` refused (BigInt, circular ref). */
  static unserializable(requestId: string, cause: unknown): ApiError {
    return new ApiError({
      status: 0,
      type: "about:blank",
      title: "Invalid request body",
      detail: "The request body could not be serialized to JSON.",
      requestId,
      isNetworkError: false,
      cause,
    });
  }

  /** A 2xx response whose body is not what the call expects (a proxy or captive-portal page). */
  static malformed(status: number, requestId: string, detail: string, cause?: unknown): ApiError {
    return new ApiError({
      status,
      type: "about:blank",
      title: "Malformed response",
      detail,
      requestId,
      isNetworkError: false,
      ...(cause !== undefined ? { cause } : {}),
    });
  }

  /** A non-2xx response with no problem body. */
  static http(response: Response, requestId: string, retryAfterMs: number | null): ApiError {
    return new ApiError({
      status: response.status,
      type: "about:blank",
      title: response.statusText || "Request failed",
      detail: `The server responded with ${response.status}.`,
      requestId,
      isNetworkError: false,
      retryAfterMs,
    });
  }
}
