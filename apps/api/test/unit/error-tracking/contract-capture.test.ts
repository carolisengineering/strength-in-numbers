import { Prisma } from "@prisma/client";
import Fastify from "fastify";
import { uuidv7 } from "uuidv7";
import { describe, expect, it, vi } from "vitest";

import type { ErrorTrackingConfig } from "../../../src/error-tracking/config.js";
import type { CaptureInput, ServerEvent } from "../../../src/error-tracking/event.js";
import { createErrorTracker, type ErrorTracker, type EventSender } from "../../../src/error-tracking/tracker.js";
import { AuthUnavailableError } from "../../../src/errors/app-error.js";
import { registerErrorContract } from "../../../src/errors/contract.js";
import { BEARER, buildTestApp, limitsWith, type TestAppOptions } from "../../helpers/build-test-app.js";
import { FakeUserRepository, FakeWorkoutRepository, fakeVerifier } from "../../helpers/fakes.js";

const ON: Extract<ErrorTrackingConfig, { enabled: true }> = {
  enabled: true,
  dsn: "https://k@o1.ingest.us.sentry.io/2",
  environment: "staging",
  release: undefined,
  bootCheck: false,
};
const quiet = { info: () => {}, warn: () => {} };
const WORKOUT_ID = "01900000-0000-7000-8000-0000000000aa";
const STARTED_AT = new Date(Date.now() - 60 * 60 * 1000).toISOString();

function recordingTracker(): ErrorTracker & { captured: CaptureInput[] } {
  const captured: CaptureInput[] = [];
  return { captured, capture: (input) => void captured.push(input), flush: async () => {} };
}

/** A real tracker over a sender that records the built events. */
async function eventTracker(now?: () => number) {
  const sent: ServerEvent[] = [];
  const sender: EventSender = { send: (event) => void sent.push(event), flush: async () => true };
  const tracker = await createErrorTracker({ config: ON, logger: quiet, load: async () => sender, ...(now ? { now } : {}) });
  return { tracker, sent };
}

/** A workout repository whose detail read throws `err`. */
function throwingDetail(err: unknown): FakeWorkoutRepository {
  return Object.assign(new FakeWorkoutRepository(), {
    getWorkoutById: async () => {
      throw err;
    },
  });
}

const raw42501 = () =>
  new Prisma.PrismaClientKnownRequestError("x", { code: "P2010", clientVersion: "test", meta: { code: "42501", message: "permission denied for table workout" } });

async function appWith(tracker: ErrorTracker, opts: TestAppOptions = {}) {
  const { app } = await buildTestApp({ ...opts, errorTracker: tracker });
  return app;
}

describe("Spec 13.1 AC5 — a 5xx through the contract is captured once; a 4xx never", () => {
  it("a route whose repository throws: one request_error, with the route template and the problem's slug", async () => {
    const tracker = recordingTracker();
    const app = await appWith(tracker, { workoutRepository: throwingDetail(new Error("boom")) });
    const res = await app.inject({ method: "GET", url: `/v1/workouts/${WORKOUT_ID}`, headers: BEARER });
    expect(res.statusCode).toBe(500);
    expect(tracker.captured).toHaveLength(1);
    expect(tracker.captured[0]).toMatchObject({ event: "request_error", route: "/v1/workouts/:id", slug: "internal" });
    expect(JSON.stringify(tracker.captured[0]!.route)).not.toContain(WORKOUT_ID);
  });

  it("404, 409, 422, 401 and 429 capture nothing", async () => {
    const tracker = recordingTracker();
    const app = await appWith(tracker, { rateLimits: limitsWith({ ip: 6 }) });
    const statuses: number[] = [];
    const go = async (method: "GET" | "POST", url: string, headers: Record<string, string>, payload?: object) =>
      statuses.push((await app.inject({ method, url, headers, ...(payload ? { payload } : {}) })).statusCode);
    await go("GET", `/v1/workouts/${WORKOUT_ID}`, BEARER);
    await go("POST", "/v1/workouts", BEARER, { clientGeneratedId: uuidv7(), startedAt: STARTED_AT });
    await go("POST", "/v1/workouts", BEARER, { clientGeneratedId: uuidv7(), startedAt: STARTED_AT });
    await go("POST", "/v1/workouts", BEARER, { clientGeneratedId: "not-a-uuid" });
    await go("GET", "/v1/me", {});
    for (let i = 0; i < 3; i += 1) await go("GET", "/v1/me", BEARER);
    expect(statuses).toEqual(expect.arrayContaining([404, 409, 422, 401, 429]));
    expect(tracker.captured).toEqual([]);
  });

  it.each([
    ["(c) the sign-in provider is unreachable", { tokenVerifier: fakeVerifier(() => { throw new AuthUnavailableError("JWKS unavailable"); }) }, 503],
    [
      "(d) the user lookup fails",
      { userRepository: Object.assign(new FakeUserRepository(), { findByAuthSub: async () => { throw new Error("database is down"); } }) },
      500,
    ],
  ] as const)("auth failure %s: one capture", async (_label, opts, status) => {
    const tracker = recordingTracker();
    const app = await appWith(tracker, opts);
    const res = await app.inject({ method: "GET", url: "/v1/me", headers: BEARER });
    expect(res.statusCode).toBe(status);
    expect(tracker.captured.map((c) => c.event)).toEqual(["request_error"]);
  });

  it("Review focus 5: a 42501 two causes deep is one rls_violation with its sqlstate, and no request_error", async () => {
    const tracker = recordingTracker();
    const wrapped = new Error("outer", { cause: new Error("middle", { cause: raw42501() }) });
    const app = await appWith(tracker, { workoutRepository: throwingDetail(wrapped) });
    await app.inject({ method: "GET", url: `/v1/workouts/${WORKOUT_ID}`, headers: BEARER });
    expect(tracker.captured).toHaveLength(1);
    expect(tracker.captured[0]).toMatchObject({ event: "rls_violation", sqlstate: "42501", route: "/v1/workouts/:id" });
  });
});

describe("Spec 13.1 AC4 — the event's request_id is the response's X-Request-Id", () => {
  it.each([
    ["minted by the server", {}],
    ["sent by the client", { "x-request-id": "client-minted-0123456789" }],
  ])("%s", async (_label, headers) => {
    const { tracker, sent } = await eventTracker();
    const app = await appWith(tracker, { workoutRepository: throwingDetail(new Error("boom")) });
    const res = await app.inject({ method: "GET", url: `/v1/workouts/${WORKOUT_ID}`, headers: { ...BEARER, ...headers } });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.tags.request_id).toBe(res.headers["x-request-id"]);
  });
});

describe("Spec 13.1 AC8 — nothing from the request reaches the bytes sent", () => {
  it("canaries in the body, query, path id, Authorization, X-Request-Id and the thrown error stay home", async () => {
    const CANARY = {
      body: "body-canary-7f3a",
      query: "query-canary-9b1c",
      id: "01900000-0000-7000-8000-00000000c0de",
      token: "eyJhbGciOiJSUzI1NiJ9.auth-canary.sig",
      requestId: "rid-canary@example.com",
      thrown: "thrown-canary leak-probe@example.com",
    };
    const bodies: string[] = [];
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init: RequestInit = {}) => {
      bodies.push(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array));
      return new Response(null, { status: 200 });
    }) as unknown as typeof fetch;
    const { createSentrySender } = await import("../../../src/error-tracking/sentry.js");
    const tracker = await createErrorTracker({ config: ON, logger: quiet, load: async (config, failed) => createSentrySender(config, failed, { fetch: fetchImpl }) });
    const repo = Object.assign(new FakeWorkoutRepository(), {
      updateWorkout: async () => {
        throw new Error(CANARY.thrown);
      },
    });
    const app = await appWith(tracker, { workoutRepository: repo });
    const res = await app.inject({
      method: "PATCH",
      url: `/v1/workouts/${CANARY.id}?q=${CANARY.query}`,
      headers: { authorization: `Bearer ${CANARY.token}`, "x-request-id": CANARY.requestId, "content-type": "application/json" },
      payload: { title: CANARY.body },
    });
    expect(res.statusCode).toBe(500);
    await tracker.flush(2000);
    expect(bodies).toHaveLength(1);
    for (const canary of Object.values(CANARY)) expect(bodies[0]).not.toContain(canary);
    expect(bodies[0]).toContain("/v1/workouts/:id");
  });
});

describe("Spec 13.1 AC10 — a broken tracker never changes the answer", () => {
  async function answer(tracker: ErrorTracker | undefined) {
    const { app } = await buildTestApp({ workoutRepository: throwingDetail(new Error("boom")), ...(tracker ? { errorTracker: tracker } : {}) });
    const res = await app.inject({ method: "GET", url: `/v1/workouts/${WORKOUT_ID}`, headers: { ...BEARER, "x-request-id": "fixed-request-id-0001" } });
    // The date header is the one that may differ between two runs.
    const headers = { ...res.headers };
    delete headers.date;
    return { status: res.statusCode, body: res.body, headers };
  }

  async function sentryTracker(fetchImpl: typeof fetch) {
    const { createSentrySender } = await import("../../../src/error-tracking/sentry.js");
    return createErrorTracker({ config: ON, logger: quiet, load: async (config, failed) => createSentrySender(config, failed, { fetch: fetchImpl }) });
  }

  it("a sender that throws, a fetch that rejects: the same status, body and headers as no tracker", async () => {
    const baseline = await answer(undefined);
    const throwing = await createErrorTracker({
      config: ON,
      logger: quiet,
      load: async () => ({
        send: () => {
          throw new Error("send blew up");
        },
        flush: async () => true,
      }),
    });
    expect(await answer(throwing)).toEqual(baseline);
    const rejecting = await sentryTracker((async () => Promise.reject(new TypeError("fetch failed"))) as unknown as typeof fetch);
    expect(await answer(rejecting)).toEqual(baseline);
  });

  it("a fetch that never answers: the response arrives while the fetch is still pending", async () => {
    const baseline = await answer(undefined);
    let called = false;
    let settled = false;
    const hanging = (() => {
      called = true;
      return new Promise<Response>(() => {}).finally(() => void (settled = true));
    }) as unknown as typeof fetch;
    const result = await answer(await sentryTracker(hanging));
    expect(result).toEqual(baseline);
    await vi.waitFor(() => expect(called).toBe(true));
    expect(settled).toBe(false);
  });
});

describe("Spec 13.1 AC11, Review focus 3 — a storm of failures sends 20 events an hour", () => {
  it("200 requests over 30 always-failing routes inside one hour send 20", async () => {
    let clock = 0;
    const { tracker, sent } = await eventTracker(() => clock);
    const app = Fastify();
    registerErrorContract(app, { errorTracker: tracker });
    for (let r = 0; r < 30; r += 1) {
      app.get(`/v1/fail${r}`, async () => {
        throw new Error("always");
      });
    }
    for (let i = 0; i < 200; i += 1) {
      clock = i * 10_000;
      expect((await app.inject({ method: "GET", url: `/v1/fail${i % 30}` })).statusCode).toBe(500);
    }
    expect(clock).toBeLessThan(60 * 60_000);
    expect(sent).toHaveLength(20);
  });
});
