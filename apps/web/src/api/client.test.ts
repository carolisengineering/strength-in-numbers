import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { z } from "zod";

import { server } from "../test/msw/server";
import { observability } from "../test/observabilityStub";
import { createApiClient, resetSignOutReportForTests, routeTemplate, type AppEnv } from "./client";
import { ApiError } from "./problem";

const BASE_URL = "https://api.test";

let getToken: ReturnType<typeof vi.fn>;
let onAuthLost: ReturnType<typeof vi.fn>;

beforeEach(() => {
  resetSignOutReportForTests();
  getToken = vi.fn().mockResolvedValue("tok-abc");
  onAuthLost = vi.fn();
});

afterEach(() => {
  vi.restoreAllMocks();
});

const makeClient = (appEnv: AppEnv = "staging") =>
  createApiClient({ baseUrl: BASE_URL, appEnv, getToken, onAuthLost });

const problemResponse = (problem: Record<string, unknown>, status: number) =>
  new HttpResponse(JSON.stringify(problem), {
    status,
    headers: { "content-type": "application/problem+json" },
  });

const VALIDATION_PROBLEM = {
  type: "https://strengthinnumbers.app/problems/validation-error",
  title: "Validation error",
  status: 422,
  detail: "The request body failed validation.",
  instance: "server-req-id",
  errors: [{ path: "displayName", message: "must be at most 80 characters" }],
};

describe("request plumbing", () => {
  it("sends Authorization, Accept and a fresh X-Request-Id", async () => {
    let seen: Headers | undefined;
    server.use(
      http.get(`${BASE_URL}/v1/me`, ({ request }) => {
        seen = request.headers;
        return HttpResponse.json({ id: "u_1" }, { status: 200 });
      }),
    );

    await makeClient().get("/v1/me");

    expect(seen?.get("authorization")).toBe("Bearer tok-abc");
    expect(seen?.get("accept")).toBe("application/json");
    expect(seen?.get("x-request-id")).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
  });

  it("JSON-serialises a patch body with Content-Type: application/json", async () => {
    let contentType: string | null = null;
    let body: unknown;
    server.use(
      http.patch(`${BASE_URL}/v1/me`, async ({ request }) => {
        contentType = request.headers.get("content-type");
        body = await request.json();
        return HttpResponse.json({ id: "u_1" }, { status: 200 });
      }),
    );

    await makeClient().patch("/v1/me", { displayName: "Sam" });

    expect(contentType).toBe("application/json");
    expect(body).toEqual({ displayName: "Sam" });
  });

  it("#399 — a patch takes a signal: one already aborted rejects as a network ApiError and never answers", async () => {
    server.use(http.patch(`${BASE_URL}/v1/me`, () => HttpResponse.json({ id: "u_1" }, { status: 200 })));
    const controller = new AbortController();
    controller.abort();

    const error = await makeClient()
      .patch("/v1/me", { displayName: "Sam" }, undefined, { signal: controller.signal })
      .then(() => "answered", (e: unknown) => e);

    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).isNetworkError).toBe(true);
  });

  it("rejects a non-serializable body with an ApiError, not a raw TypeError", async () => {
    const circular: Record<string, unknown> = {};
    circular["self"] = circular;

    const error = (await makeClient()
      .patch("/v1/me", circular)
      .catch((e: unknown) => e)) as ApiError;

    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(0);
    expect(error.title).toBe("Invalid request body");
    expect(error.isNetworkError).toBe(false);
    expect(error.requestId).toMatch(/^[0-9a-f-]{36}$/i);
  });

  it("parses a 2xx body through the supplied schema", async () => {
    const Me = z.object({ id: z.string() });
    server.use(
      http.get(`${BASE_URL}/v1/me`, () =>
        HttpResponse.json({ id: "u_1", extra: 9 }, { status: 200 }),
      ),
    );

    await expect(makeClient().get("/v1/me", Me)).resolves.toEqual({ id: "u_1" });
  });

  it("returns the raw body when no schema is supplied", async () => {
    server.use(
      http.get(`${BASE_URL}/v1/me`, () =>
        HttpResponse.json({ id: "u_1", extra: 9 }, { status: 200 }),
      ),
    );

    await expect(makeClient().get("/v1/me")).resolves.toEqual({
      id: "u_1",
      extra: 9,
    });
  });

  it("resolves undefined for a 204 response", async () => {
    server.use(
      http.delete(
        `${BASE_URL}/v1/thing/1`,
        () => new HttpResponse(null, { status: 204 }),
      ),
    );

    await expect(makeClient().delete("/v1/thing/1")).resolves.toBeUndefined();
  });

  it("throws a Malformed response ApiError on non-JSON 2xx", async () => {
    server.use(
      http.get(`${BASE_URL}/v1/me`, () =>
        HttpResponse.text("not json", {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      ),
    );

    await expect(makeClient().get("/v1/me")).rejects.toMatchObject({
      name: "ApiError",
      title: "Malformed response",
    });
  });
});

describe("AC11 — typed errors from problem+json", () => {
  it("maps an application/problem+json response to a fully populated ApiError", async () => {
    let sentRequestId: string | null = null;
    server.use(
      http.get(`${BASE_URL}/v1/me`, ({ request }) => {
        sentRequestId = request.headers.get("x-request-id");
        return problemResponse(VALIDATION_PROBLEM, 422);
      }),
    );

    const error: unknown = await makeClient()
      .get("/v1/me")
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ApiError);
    const apiError = error as ApiError;
    expect(apiError.status).toBe(422);
    expect(apiError.type).toBe("validation-error");
    expect(apiError.title).toBe("Validation error");
    expect(apiError.detail).toBe("The request body failed validation.");
    expect(apiError.errors).toEqual([
      { path: "displayName", message: "must be at most 80 characters" },
    ]);
    expect(apiError.instance).toBe("server-req-id");
    expect(apiError.isNetworkError).toBe(false);
    expect(apiError.isValidation()).toBe(true);
    expect(apiError.requestId).toBe(sentRequestId);
    expect(apiError.requestId).toMatch(/[0-9a-f-]{36}/i);
  });

  it("Spec 05.2 AC14 — a 429 carries the parsed Retry-After as retryAfterMs", async () => {
    server.use(
      http.get(
        `${BASE_URL}/v1/me`,
        () =>
          new HttpResponse(
            JSON.stringify({
              type: "https://strengthinnumbers.app/problems/rate-limited",
              title: "Too many requests",
              status: 429,
              detail: "Too many requests — retry after 12 seconds.",
              instance: "server-req-id",
            }),
            { status: 429, headers: { "content-type": "application/problem+json", "retry-after": "12" } },
          ),
      ),
    );
    const error = (await makeClient()
      .get("/v1/me")
      .catch((e: unknown) => e)) as ApiError;
    expect(error).toBeInstanceOf(ApiError);
    expect(error.type).toBe("rate-limited");
    expect(error.retryAfterMs).toBe(12_000);
  });

  it("Spec 05.2 AC14 — a non-problem 429 still carries retryAfterMs", async () => {
    server.use(
      http.get(`${BASE_URL}/v1/me`, () => new HttpResponse("slow down", { status: 429, headers: { "retry-after": "3" } })),
    );
    const error = (await makeClient()
      .get("/v1/me")
      .catch((e: unknown) => e)) as ApiError;
    expect(error.status).toBe(429);
    expect(error.retryAfterMs).toBe(3_000);
  });

  it("maps a dropped connection to a network ApiError (status 0, about:blank)", async () => {
    server.use(http.get(`${BASE_URL}/v1/ping`, () => HttpResponse.error()));

    const error: unknown = await makeClient()
      .get("/v1/ping")
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ApiError);
    const apiError = error as ApiError;
    expect(apiError.isNetworkError).toBe(true);
    expect(apiError.status).toBe(0);
    expect(apiError.type).toBe("about:blank");
    expect(apiError.requestId).toMatch(/[0-9a-f-]{36}/i);
  });

  it("keeps the transport status when a non-2xx body is not problem+json", async () => {
    server.use(
      http.get(`${BASE_URL}/down`, () =>
        HttpResponse.text("<html>502</html>", {
          status: 502,
          headers: { "content-type": "text/html" },
        }),
      ),
    );

    const error = (await makeClient()
      .get("/down")
      .catch((e: unknown) => e)) as ApiError;

    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(502);
    expect(error.type).toBe("about:blank");
    expect(error.isNetworkError).toBe(false);
  });

  it("degrades a JSON error body that is not problem-shaped", async () => {
    server.use(
      http.get(`${BASE_URL}/oops`, () =>
        HttpResponse.json({ nope: true }, { status: 500 }),
      ),
    );

    const error = (await makeClient()
      .get("/oops")
      .catch((e: unknown) => e)) as ApiError;

    expect(error.status).toBe(500);
    expect(error.type).toBe("about:blank");
  });

  it("a 503 auth-unavailable problem becomes an ApiError of that type", async () => {
    server.use(
      http.get(`${BASE_URL}/v1/me`, () =>
        problemResponse(
          {
            type: "https://strengthinnumbers.app/problems/auth-unavailable",
            title: "Authentication temporarily unavailable",
            status: 503,
            detail: "Unable to validate credentials right now.",
            instance: "rid",
          },
          503,
        ),
      ),
    );

    const error = (await makeClient()
      .get("/v1/me")
      .catch((e: unknown) => e)) as ApiError;

    expect(error.status).toBe(503);
    expect(error.type).toBe("auth-unavailable");
  });
});

describe("AC12 — 401 triggers exactly one silent retry", () => {
  it("refreshes the token once and retries when the first attempt is 401", async () => {
    let calls = 0;
    server.use(
      http.get(`${BASE_URL}/v1/me`, () => {
        calls += 1;
        return calls === 1
          ? new HttpResponse(null, { status: 401 })
          : HttpResponse.json({ id: "u_1" }, { status: 200 });
      }),
    );
    getToken
      .mockReset()
      .mockResolvedValueOnce("stale-token")
      .mockResolvedValueOnce("fresh-token");

    const body = await makeClient().get("/v1/me");

    expect(body).toEqual({ id: "u_1" });
    expect(calls).toBe(2);
    expect(getToken).toHaveBeenCalledTimes(2);
    expect(getToken).toHaveBeenNthCalledWith(1, undefined);
    expect(getToken).toHaveBeenNthCalledWith(2, { ignoreCache: true });
    expect(onAuthLost).not.toHaveBeenCalled();
  });

  it("calls onAuthLost once and throws when the retry is also 401", async () => {
    let calls = 0;
    server.use(
      http.get(`${BASE_URL}/v1/me`, () => {
        calls += 1;
        return problemResponse(
          {
            type: "https://strengthinnumbers.app/problems/unauthenticated",
            title: "Unauthenticated",
            status: 401,
            detail: "Authentication is required to access this resource.",
            instance: "rid",
          },
          401,
        );
      }),
    );

    const error = (await makeClient()
      .get("/v1/me")
      .catch((e: unknown) => e)) as ApiError;

    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(401);
    expect(error.type).toBe("unauthenticated");
    expect(calls).toBe(2);
    expect(getToken).toHaveBeenCalledTimes(2);
    expect(getToken).toHaveBeenNthCalledWith(2, { ignoreCache: true });
    expect(onAuthLost).toHaveBeenCalledTimes(1);
  });

  it("treats a getToken rejection as a lost session (onAuthLost + status-0 ApiError)", async () => {
    getToken.mockReset().mockRejectedValue(new Error("missing_refresh_token"));

    const error = (await makeClient()
      .get("/v1/me")
      .catch((e: unknown) => e)) as ApiError;

    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(0);
    expect(error.isNetworkError).toBe(false);
    expect(error.type).toBe("about:blank");
    expect(onAuthLost).toHaveBeenCalledTimes(1);
  });
});

describe("routeTemplate — static observability tag", () => {
  it("drops the query string and replaces UUID / numeric segments", () => {
    expect(routeTemplate("/v1/me")).toBe("/v1/me");
    expect(routeTemplate("/v1/exercises?since=1.736")).toBe(
      "/v1/exercises",
    );
    expect(
      routeTemplate("/v1/workouts/018f4e8a-1c2d-4f3a-8b6c-9d0e1f2a3b4c/sets/42#x"),
    ).toBe("/v1/workouts/:id/sets/:id");
  });
});

describe("Q15 — response validation is dev-hard, prod-warn", () => {
  const Me = z.object({ id: z.string() });

  it("throws on a schema mismatch when appEnv is not production", async () => {
    let sentId: string | null = null;
    server.use(
      http.get(`${BASE_URL}/v1/me`, ({ request }) => {
        sentId = request.headers.get("X-Request-Id");
        return HttpResponse.json({ wrong: true }, { status: 200 });
      }),
    );

    // Refactor 2 F §2.5: an ApiError like every other failure of the client, so it carries the request id.
    const error = await makeClient("staging")
      .get("/v1/me", Me)
      .then(
        () => null,
        (thrown: unknown) => thrown,
      );
    expect(error).toBeInstanceOf(ApiError);
    const malformed = error as ApiError;
    expect(malformed.status).toBe(200);
    expect(malformed.title).toBe("Malformed response");
    expect(sentId).toMatch(/^[0-9a-f-]{36}$/);
    expect(malformed.requestId).toBe(sentId);
    expect(malformed.isNetworkError).toBe(false);
    expect(malformed.cause).toBeInstanceOf(z.ZodError);
    expect(observability.reportError).not.toHaveBeenCalled();
  });

  it("console.warns, reports via the reportError seam, and passes the raw body through when appEnv is production", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    server.use(
      http.get(`${BASE_URL}/v1/me`, () =>
        HttpResponse.json({ wrong: true }, { status: 200 }),
      ),
    );

    const body = await makeClient("production").get("/v1/me", Me);

    expect(body).toEqual({ wrong: true });
    expect(warn).toHaveBeenCalledTimes(1);
    // Spec 04.0 §9 (seam shipped in 04.1): the prod-path failure is reported
    // with static tags only — no body content, no token.
    expect(observability.reportError).toHaveBeenCalledTimes(1);
    expect(observability.reportError).toHaveBeenCalledWith(expect.any(Error), {
      source: "api-schema",
      op: "parse-response",
      path: "/v1/me",
      request_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
    });
  });
});

describe("AC1 — the cache option reaches fetch (Spec 06.0)", () => {
  it("passes cache on the first attempt and on the 401 retry", async () => {
    let n = 0;
    server.use(
      http.get(`${BASE_URL}/v1/exercises`, () => {
        n += 1;
        return n === 1
          ? new HttpResponse(null, { status: 401 })
          : HttpResponse.json({ ok: true }, { status: 200 });
      }),
    );
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    await makeClient().request("/v1/exercises", { cache: "no-store" });

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(fetchSpy.mock.calls[0]?.[1]).toMatchObject({ cache: "no-store" });
    expect(fetchSpy.mock.calls[1]?.[1]).toMatchObject({ cache: "no-store" });
  });

  it("leaves the fetch init without a cache key when the option is omitted", async () => {
    server.use(
      http.get(`${BASE_URL}/v1/exercises`, () =>
        HttpResponse.json({ ok: true }, { status: 200 }),
      ),
    );
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    await makeClient().request("/v1/exercises");

    expect(fetchSpy.mock.calls[0]?.[1]).not.toHaveProperty("cache");
  });
});

describe("minor 1063 — a patch aborted mid-flight", () => {
  it("minor 1063: aborted while the server holds it, the patch rejects as a network ApiError", async () => {
    let arrive!: () => void;
    const arrived = new Promise<void>((resolve) => {
      arrive = resolve;
    });
    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.use(
      http.patch(`${BASE_URL}/v1/me`, async () => {
        arrive();
        await released;
        return HttpResponse.json({ id: "u_1" }, { status: 200 });
      }),
    );
    const controller = new AbortController();

    const result = makeClient()
      .patch("/v1/me", { displayName: "Sam" }, undefined, { signal: controller.signal })
      .then(() => "answered", (e: unknown) => e);
    await arrived; // Review Focus 5: the request is out and held, so this is not the pre-aborted case
    controller.abort();
    release();

    const error = await result;
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).isNetworkError).toBe(true);
  });
});

describe("refactor 2 PR 3b §4.3 — a forced sign-out is reported, once, before onAuthLost", () => {
  const authReports = () => observability.reportError.mock.calls.filter(([, c]) => (c as { source: string }).source === "auth");
  const unauthenticated = () =>
    problemResponse({ type: "https://strengthinnumbers.app/problems/unauthenticated", title: "Unauthenticated", status: 401, instance: "rid" }, 401);

  it("a lost session at the token step reports token-lost with the allow-listed code, before onAuthLost", async () => {
    const cause = Object.assign(new Error("x"), { error: "invalid_grant" });
    getToken.mockReset().mockRejectedValue(cause);
    let reportedFirst = false;
    onAuthLost.mockImplementation(() => {
      reportedFirst = authReports().length === 1;
    });
    await makeClient().get("/v1/me").catch(() => undefined);
    expect(authReports()).toEqual([[cause, { source: "auth", op: "token-lost", code: "invalid_grant" }]]);
    expect(reportedFirst).toBe(true);
  });

  it("a second 401 after the forced refresh reports second-401 with the ApiError", async () => {
    server.use(http.get(`${BASE_URL}/v1/me`, unauthenticated));
    const error = await makeClient().get("/v1/me").catch((e: unknown) => e);
    expect(authReports()).toEqual([[error, { source: "auth", op: "second-401", code: "other" }]]);
  });

  it("a token failure that is the network reports nothing", async () => {
    getToken.mockReset().mockRejectedValue(new TypeError("fetch failed"));
    await makeClient().get("/v1/me").catch(() => undefined);
    expect(authReports()).toEqual([]);
    expect(onAuthLost).not.toHaveBeenCalled();
  });

  it("two clients (useApi builds one per component) losing the session report once for the page (code review)", async () => {
    getToken.mockReset().mockRejectedValue(Object.assign(new Error("x"), { error: "login_required" }));
    await Promise.all([makeClient().get("/v1/me").catch(() => undefined), makeClient().get("/v1/routines").catch(() => undefined)]);
    expect(onAuthLost).toHaveBeenCalledTimes(2);
    expect(authReports()).toHaveLength(1);
  });

  it("two requests losing the session in the same tick report once (Review focus 4)", async () => {
    getToken.mockReset().mockRejectedValue(Object.assign(new Error("x"), { error: "login_required" }));
    const client = makeClient();
    await Promise.all([client.get("/v1/me").catch(() => undefined), client.get("/v1/routines").catch(() => undefined)]);
    expect(onAuthLost).toHaveBeenCalledTimes(2);
    expect(authReports()).toHaveLength(1);
  });
});
