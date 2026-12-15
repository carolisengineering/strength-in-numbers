import { randomUUID } from "node:crypto";

/** Spec 16 — the CLI's own API calls (seed and cleanup). Lifters' requests go through k6, not this. */
export interface ApiResponse {
  status: number;
  body: unknown;
  /** From a 429's `Retry-After` header, in seconds. */
  retryAfterS?: number;
  /** The `X-Request-Id` this request was sent with; the API logs it, so it is the one to search for (refactor 2 PR 4a). */
  requestId: string;
}

export interface Api {
  get(path: string): Promise<ApiResponse>;
  post(path: string, body: unknown): Promise<ApiResponse>;
  patch(path: string, body: unknown): Promise<ApiResponse>;
  del(path: string): Promise<ApiResponse>;
}

/** Bearer auth and a fresh `X-Request-Id` per request (the API honors ids matching `[A-Za-z0-9._-]{1,128}`). */
export function apiFor(baseUrl: string, token: string, fetchFn: typeof fetch = fetch): Api {
  const call = async (method: string, path: string, body?: unknown): Promise<ApiResponse> => {
    const requestId = `loadtest-${randomUUID()}`;
    const res = await fetchFn(`${baseUrl}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        "x-request-id": requestId,
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    let parsed: unknown = undefined;
    if (text.length > 0) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = text;
      }
    }
    const retryAfter = Number(res.headers.get("retry-after"));
    return { status: res.status, body: parsed, requestId, ...(retryAfter > 0 ? { retryAfterS: retryAfter } : {}) };
  };
  return {
    get: (path) => call("GET", path),
    post: (path, body) => call("POST", path, body),
    patch: (path, body) => call("PATCH", path, body),
    del: (path) => call("DELETE", path),
  };
}

/** A problem type's last segment, kept only when it looks like one of the API's own slugs. */
const PROBLEM_SLUG = /^[a-z0-9-]{1,60}$/;

function problemSlug(body: unknown): string | undefined {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return undefined;
  const type: unknown = (body as { type?: unknown }).type;
  if (typeof type !== "string") return undefined;
  const last = type.slice(type.lastIndexOf("/") + 1);
  return PROBLEM_SLUG.test(last) ? last : undefined;
}

/**
 * Refactor 2 PR 4a §2.1 — the error for a request that answered something unexpected: the method, the path as a
 * template (never a real id), the status, the problem type's slug when there is one and the request id. Never the
 * body, `title` or `detail`.
 */
export function unexpected(method: string, path: string, res: ApiResponse): Error {
  const slug = problemSlug(res.body);
  return new Error(`${method} ${path} answered ${res.status} (${slug === undefined ? "" : `${slug}, `}request ${res.requestId})`);
}
