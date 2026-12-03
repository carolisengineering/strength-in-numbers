import { HttpResponse } from "msw";

import { ApiError } from "../api";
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

/** The `ApiError` a client throws for that status and slug, for the fakes that throw instead of answering. */
export function apiError(status: number, slug: string): ApiError {
  return new ApiError({ status, type: `${PROBLEM_BASE}${slug}`, title: slug, requestId: "fake" });
}
