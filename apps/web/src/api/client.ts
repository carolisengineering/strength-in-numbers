import { reportError } from "../observability/reportError";
import { authErrorCode } from "../auth/authErrorCode";
import { filenameFromContentDisposition } from "./contentDisposition";
import { ApiError, parseProblem, parseRetryAfter } from "./problem";
import { newRequestId, REQUEST_ID_HEADER } from "./requestId";

/**
 * React-free authed API client (Spec 04.0 §6.4, Q13, AC11 / AC12).
 *
 * Takes callbacks, not React: `getToken` (bound to Auth0's
 * `getAccessTokenSilently` by `useApi` in step 4) and `onAuthLost` (a
 * `logout`-based reset). Imports no React and touches no DOM beyond `fetch` /
 * `crypto.randomUUID`, so a future React Native app can lift it as-is.
 *
 * Per request: attach `Authorization: Bearer` + a fresh `X-Request-Id`; map a
 * non-2xx `application/problem+json` body to a typed `ApiError`; a `fetch`
 * rejection becomes an `ApiError` with `isNetworkError` / `status: 0`; on a
 * `401`, refresh the token once and retry once. 2xx bodies are `schema.parse`d
 * when a `@sin/core` schema is supplied — a mismatch throws when
 * `appEnv !== "production"` and is downgraded to a `console.warn` plus a
 * `reportError()` call in production (Q15; Spec 04.0 §9 — the seam shipped in
 * Spec 04.1).
 */

export type AppEnv = "local" | "staging" | "production";

export interface GetTokenOptions {
  ignoreCache?: boolean;
}

/** Structurally satisfied by any `@sin/core` Zod schema (`z.infer` DTO). */
export interface ResponseSchema<T> {
  parse: (data: unknown) => T;
}

export interface CreateApiClientOptions {
  readonly baseUrl: string;
  readonly appEnv: AppEnv;
  readonly getToken: (options?: GetTokenOptions) => Promise<string>;
  readonly onAuthLost: () => void;
}

export interface ApiRequestOptions {
  readonly method?: string;
  readonly body?: unknown;
  readonly schema?: ResponseSchema<unknown>;
  readonly signal?: AbortSignal;
  /**
   * Passed to `fetch` as-is. `"no-store"` keeps the browser HTTP cache out of
   * the request entirely (Spec 06.0 AC1 — catalog sync).
   */
  readonly cache?: RequestCache;
}

export interface RequestBlobOptions {
  readonly signal?: AbortSignal;
  /** Used when the response has no usable `Content-Disposition` filename. */
  readonly fallbackFilename?: string;
}

export interface BlobResponse {
  readonly blob: Blob;
  readonly filename: string;
}

export interface ApiClient {
  request: <T = unknown>(path: string, options?: ApiRequestOptions) => Promise<T>;
  /** Spec 12: a raw-bytes GET (a file download). Same auth, 401 refresh and ApiError mapping as request(). */
  requestBlob: (path: string, options?: RequestBlobOptions) => Promise<BlobResponse>;
  get: <T = unknown>(path: string, schema?: ResponseSchema<T>) => Promise<T>;
  post: <T = unknown>(
    path: string,
    body?: unknown,
    schema?: ResponseSchema<T>,
  ) => Promise<T>;
  /** `options.signal` aborts the request (the regroup queue's time limit, #399). */
  patch: <T = unknown>(
    path: string,
    body?: unknown,
    schema?: ResponseSchema<T>,
    options?: { readonly signal?: AbortSignal },
  ) => Promise<T>;
  delete: <T = unknown>(path: string, schema?: ResponseSchema<T>) => Promise<T>;
}

const ID_SEGMENT = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\d+)$/i;

/**
 * `/v1/workouts/018f…?x=1` → `/v1/workouts/:id`. Keeps observability tags
 * static: no query string, no UUID / numeric path segments.
 */
export function routeTemplate(path: string): string {
  const [pathname = ""] = path.split(/[?#]/);
  return pathname
    .split("/")
    .map((segment) => (ID_SEGMENT.test(segment) ? ":id" : segment))
    .join("/");
}

/** The browser's own answer, true where it has none. Right on a page opened offline, unlike `onlineManager` (minor 1217). */
export const browserOnline = (): boolean => typeof navigator === "undefined" || navigator.onLine !== false;

/**
 * Is a token failure a lost session (log out, clear user data) rather than the network? Spec 06.2
 * AC9: logging out clears the outbox of sets the lifter has not saved yet, so a failure is the
 * network when the browser is offline, when fetch itself failed (`TypeError`), or when Auth0's token
 * request timed out. Anything else — the listed lost-session codes, but also an unlisted code such as
 * `mfa_required` or a blocked user's `access_denied` — is a real auth problem (owner decision, code
 * review #4): treating it as the network would retry forever on a working connection.
 */
export function isLostSession(cause: unknown, online: boolean = browserOnline()): boolean {
  if (!online || cause instanceof TypeError) return false;
  const code = cause instanceof Error ? (cause as Error & { error?: unknown }).error : undefined;
  return code !== "timeout";
}


/**
 * Refactor 2 PR 3b §4.3: a forced sign-out is reported once per page load. `onAuthLost` unloads the page, and several
 * requests can lose the session in the same tick (Review focus 4), each through its own client (`useApi` builds one
 * per component); the first one's report is the one that counts.
 */
let lossReported = false;
function firstLoss(): boolean {
  if (lossReported) return false;
  lossReported = true;
  return true;
}

/** Test-only: a new page load. Each test file has its own module copy; `client.test.ts` resets it between tests. */
export function resetSignOutReportForTests(): void {
  lossReported = false;
}

export function createApiClient(options: CreateApiClientOptions): ApiClient {
  const { baseUrl, appEnv, getToken, onAuthLost } = options;

  async function fetchOnce(
    url: string,
    options_: ApiRequestOptions,
    requestId: string,
    ignoreCache: boolean,
  ): Promise<Response> {
    let token: string;
    try {
      token = await getToken(ignoreCache ? { ignoreCache: true } : undefined);
    } catch (cause) {
      if (!isLostSession(cause)) throw ApiError.network(requestId, cause);
      // No token — a lost session (cold cache `missing_refresh_token`, or a
      // rotation-reuse failure). AC12. Reported first: the page unloads after `onAuthLost` (Spec 13.1 AC24).
      if (firstLoss()) reportError(cause, { source: "auth", op: "token-lost", code: authErrorCode(cause) });
      onAuthLost();
      throw ApiError.sessionExpired(requestId, cause);
    }

    const headers = new Headers({
      Accept: "application/json",
      Authorization: `Bearer ${token}`,
      [REQUEST_ID_HEADER]: requestId,
    });

    let payload: string | undefined;
    if (options_.body !== undefined) {
      headers.set("Content-Type", "application/json");
      try {
        payload = JSON.stringify(options_.body);
      } catch (cause) {
        // A non-serializable body (BigInt, circular ref). `ApiError` is the one
        // type every client call rejects with, so surface it as one rather than
        // a raw TypeError the UI's `instanceof ApiError` branches would miss.
        throw ApiError.unserializable(requestId, cause);
      }
    }

    try {
      return await fetch(url, {
        method: options_.method ?? "GET",
        headers,
        body: payload,
        signal: options_.signal,
        ...(options_.cache !== undefined ? { cache: options_.cache } : {}),
      });
    } catch (cause) {
      throw ApiError.network(requestId, cause);
    }
  }

  async function readError(
    response: Response,
    requestId: string,
  ): Promise<ApiError> {
    const contentType = response.headers.get("content-type") ?? "";
    // Spec 05.2: a 429 says how long to wait.
    const retryAfterMs = parseRetryAfter(response.headers.get("retry-after"));
    if (contentType.includes("json")) {
      let body: unknown;
      try {
        body = await response.json();
      } catch {
        body = undefined;
      }
      const problem = parseProblem(body, response.status);
      if (problem) return ApiError.fromProblem(problem, requestId, retryAfterMs);
    } else {
      // Drain the body defensively; its content is not useful.
      try {
        await response.text();
      } catch {
        /* ignore */
      }
    }
    return ApiError.http(response, requestId, retryAfterMs);
  }

  /**
   * Token, the single 401 refresh-and-retry, `onAuthLost`, and the non-2xx → ApiError mapping —
   * shared by `request()` and `requestBlob()` (Spec 12 AC4). Resolves only with an `ok` response.
   */
  async function send(
    path: string,
    options_: ApiRequestOptions,
    requestId: string,
  ): Promise<Response> {
    const url = `${baseUrl}${path}`;

    let response = await fetchOnce(url, options_, requestId, false);

    if (response.status === 401) {
      response = await fetchOnce(url, options_, requestId, true);
      if (response.status === 401) {
        const error = await readError(response, requestId);
        if (firstLoss()) reportError(error, { source: "auth", op: "second-401", code: "other" });
        onAuthLost();
        throw error;
      }
    }

    if (!response.ok) {
      throw await readError(response, requestId);
    }
    return response;
  }

  async function request<T = unknown>(
    path: string,
    options_: ApiRequestOptions = {},
  ): Promise<T> {
    const requestId = newRequestId();
    const response = await send(path, options_, requestId);

    let data: unknown;
    if (response.status === 204) {
      data = undefined;
    } else {
      try {
        data = await response.json();
      } catch (cause) {
        throw ApiError.malformed(response.status, requestId, "The server returned a 2xx response that was not valid JSON.", cause);
      }
    }

    const { schema } = options_;
    if (schema) {
      try {
        return schema.parse(data) as T;
      } catch (error) {
        if (appEnv !== "production") {
          throw ApiError.malformed(response.status, requestId, "The server's response did not match the expected shape.", error);
        }
        console.warn(
          `[api] ${path} response failed schema validation; passing the raw body through (requestId=${requestId})`,
        );
        // Static tags only (DESIGN §8.1): the query string is dropped and
        // id-like segments are replaced so no per-user value reaches the seam.
        reportError(error, {
          source: "api-schema",
          op: "parse-response",
          path: routeTemplate(path),
          request_id: requestId,
        });
        return data as T;
      }
    }

    return data as T;
  }

  async function requestBlob(
    path: string,
    options_: RequestBlobOptions = {},
  ): Promise<BlobResponse> {
    const requestId = newRequestId();
    const response = await send(path, { method: "GET", signal: options_.signal }, requestId);

    // A 2xx that is not JSON is a proxy / captive-portal page: never hand it back as the file.
    if (!(response.headers.get("content-type") ?? "").includes("json")) {
      try {
        await response.text();
      } catch {
        /* ignore */
      }
      throw ApiError.malformed(response.status, requestId, "The server returned a 2xx response that was not JSON.");
    }

    let blob: Blob;
    try {
      blob = await response.blob();
    } catch (cause) {
      throw ApiError.network(requestId, cause);
    }
    return {
      blob,
      filename: filenameFromContentDisposition(
        response.headers.get("content-disposition"),
        options_.fallbackFilename,
      ),
    };
  }

  function get<T = unknown>(
    path: string,
    schema?: ResponseSchema<T>,
  ): Promise<T> {
    return request<T>(path, { method: "GET", schema });
  }

  function post<T = unknown>(
    path: string,
    body?: unknown,
    schema?: ResponseSchema<T>,
  ): Promise<T> {
    return request<T>(path, { method: "POST", body, schema });
  }

  function patch<T = unknown>(
    path: string,
    body?: unknown,
    schema?: ResponseSchema<T>,
    options?: { readonly signal?: AbortSignal },
  ): Promise<T> {
    return request<T>(path, { method: "PATCH", body, schema, ...(options?.signal ? { signal: options.signal } : {}) });
  }

  function del<T = unknown>(
    path: string,
    schema?: ResponseSchema<T>,
  ): Promise<T> {
    return request<T>(path, { method: "DELETE", schema });
  }

  return { request, requestBlob, get, post, patch, delete: del };
}
