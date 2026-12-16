import { HttpResponse } from "msw";

import { ApiError, type ProblemFieldError } from "../api";
import { PROBLEM_BASE } from "./problemBase";

/**
 * A problem response as the API sends one: `type` on the API's problem base (`"about:blank"` passes through), the
 * slug as `title`, and `extra` (a 422's `errors`) spread into the body.
 */
export function problemResponse(
  status: number,
  slug: string,
  extra: { errors?: { path: string; message: string }[] } = {},
): Response {
  return new HttpResponse(
    JSON.stringify({
      type: slug === "about:blank" ? slug : `${PROBLEM_BASE}${slug}`,
      title: slug,
      status,
      detail: "Test problem",
      instance: "req-fake",
      ...extra,
    }),
    { status, headers: { "content-type": "application/problem+json" } },
  );
}

/**
 * The `ApiError` a client throws for that status and slug, for the fakes that throw instead of answering. The type is
 * on the real problem base; the title is the slug and the request id `"fake"` unless given (refactor 2 PR 8a: every
 * hand-built test error goes through this, `blankProblem` or `networkError`).
 */
export function apiError(
  status: number,
  slug: string,
  opts: { errors?: ProblemFieldError[]; detail?: string; title?: string; requestId?: string; retryAfterMs?: number } = {},
): ApiError {
  return new ApiError({
    status,
    type: `${PROBLEM_BASE}${slug}`,
    title: opts.title ?? slug,
    requestId: opts.requestId ?? "fake",
    ...(opts.errors !== undefined && { errors: opts.errors }),
    ...(opts.detail !== undefined && { detail: opts.detail }),
    ...(opts.retryAfterMs !== undefined && { retryAfterMs: opts.retryAfterMs }),
  });
}

/** An `about:blank` problem (a status with no slug), titled as `ApiError.http` titles one with no status text. */
export function blankProblem(
  status: number,
  opts: { requestId?: string; title?: string; detail?: string; retryAfterMs?: number; errors?: ProblemFieldError[] } = {},
): ApiError {
  return new ApiError({
    status,
    type: "about:blank",
    title: opts.title ?? "Request failed",
    requestId: opts.requestId ?? "fake",
    ...(opts.errors !== undefined && { errors: opts.errors }),
    ...(opts.detail !== undefined && { detail: opts.detail }),
    ...(opts.retryAfterMs !== undefined && { retryAfterMs: opts.retryAfterMs }),
  });
}

/** A `fetch` rejection, built the way `ApiError.network` builds one (so `isNetworkError` is true). */
export function networkError(opts: { requestId?: string; cause?: unknown; detail?: string } = {}): ApiError {
  const real = ApiError.network(opts.requestId ?? "fake", opts.cause);
  if (opts.detail === undefined) return real;
  return new ApiError({
    status: real.status,
    type: real.typeUrl,
    title: real.title,
    detail: opts.detail,
    requestId: real.requestId,
    isNetworkError: true,
    cause: opts.cause,
  });
}
