import http from "node:http";
import type { FastifyRequest } from "fastify";
import { uuidv7 } from "uuidv7";
import { describe, expect, it, vi } from "vitest";
import { appendHook, InflightCounter } from "../../src/plugins/rate-limit.js";
import { RateLimitedError } from "../../src/errors/app-error.js";
import { buildTestApp, limitsWith, BEARER } from "../helpers/build-test-app.js";
import { capturingLogger } from "../helpers/capturing-logger.js";

const startWorkout = () => ({
  method: "POST" as const,
  url: "/v1/workouts",
  headers: BEARER,
  payload: { clientGeneratedId: uuidv7(), startedAt: new Date(Date.now() - 60_000).toISOString() },
});
const patchMe = { method: "PATCH" as const, url: "/v1/me", headers: BEARER, payload: { displayName: "x" } };

function gate() {
  let open!: () => void;
  const opened = new Promise<void>((r) => (open = r));
  return { opened, open };
}
async function until(cond: () => boolean) {
  for (let i = 0; i < 200 && !cond(); i += 1) await new Promise((r) => setImmediate(r));
  expect(cond()).toBe(true);
}

/** An app whose createWorkout parks on the gate until opened; `entered` counts arrivals. */
async function gatedApp(inflight: number) {
  const built = await buildTestApp({ rateLimits: limitsWith({ inflight }) });
  const g = gate();
  let entered = 0;
  const original = built.workoutRepo.createWorkout.bind(built.workoutRepo);
  built.workoutRepo.createWorkout = (async (...args: Parameters<typeof original>) => {
    entered += 1;
    await g.opened;
    return original(...args);
  }) as typeof original;
  return { ...built, g, entered: () => entered };
}

describe("AC8 — InflightCounter releases exactly once", () => {
  const req = (id: string) => ({ user: { id }, log: { warn: vi.fn() } }) as unknown as FastifyRequest;
  it("acquire/release/release leaves the map empty; over max throws Retry-After 1", () => {
    const c = new InflightCounter(1);
    const a = req("u1");
    c.acquire(a);
    expect(c.size).toBe(1);
    let err: unknown;
    try {
      c.acquire(req("u1"));
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(RateLimitedError);
    expect((err as RateLimitedError).retryAfterSeconds).toBe(1);
    c.release(a);
    c.release(a);
    expect(c.size).toBe(0);
    c.release(req("u2")); // never acquired: no-op
    expect(c.size).toBe(0);
  });
  it("AC10 — a request with no user is let through (fail open), never a TypeError / 500", () => {
    const c = new InflightCounter(1);
    const anonymous = { log: { warn: vi.fn() } } as unknown as FastifyRequest;
    expect(() => c.acquire(anonymous)).not.toThrow();
    expect(c.size).toBe(0);
    c.release(anonymous);
    expect(c.size).toBe(0);
  });
});

describe("AC7 — the write past inflight.max is rejected at once", () => {
  it("one parked write + inflight 1 → a second write is 429 Retry-After 1; after it finishes, writes work", async () => {
    const { app, g, entered } = await gatedApp(1);
    const first = app.inject(startWorkout());
    await until(() => entered() === 1);
    const second = await app.inject(patchMe);
    expect(second.statusCode).toBe(429);
    expect(second.headers["retry-after"]).toBe("1");
    g.open();
    expect((await first).statusCode).toBe(201);
    expect((await app.inject(patchMe)).statusCode).toBe(200);
  });
  it("reads are not counted", async () => {
    const { app, g, entered } = await gatedApp(1);
    const first = app.inject(startWorkout());
    await until(() => entered() === 1);
    expect((await app.inject({ method: "GET", url: "/v1/me", headers: BEARER })).statusCode).toBe(200);
    g.open();
    await first;
  });
});

describe("AC8 — the slot is released on success, on an AppError and on a 500", () => {
  it("inflight 1: each outcome is followed by a write that is not 429", async () => {
    const { app, workoutRepo } = await buildTestApp({ rateLimits: limitsWith({ inflight: 1 }) });
    expect((await app.inject(patchMe)).statusCode).toBe(200);
    expect((await app.inject(patchMe)).statusCode).toBe(200);
    const notFound = await app.inject({ method: "PATCH", url: `/v1/sets/${uuidv7()}`, headers: BEARER, payload: { reps: 1 } });
    expect(notFound.statusCode).toBe(404);
    expect((await app.inject(patchMe)).statusCode).toBe(200);
    workoutRepo.createWorkout = (async () => {
      throw new Error("boom");
    }) as typeof workoutRepo.createWorkout;
    expect((await app.inject(startWorkout())).statusCode).toBe(500);
    expect((await app.inject(patchMe)).statusCode).toBe(200);
  });
});

describe("AC8 — a client abort keeps the slot until the handler finishes (D13)", () => {
  it("held while parked after the abort, released when the handler returns", async () => {
    const { app, g, entered } = await gatedApp(1);
    await app.listen({ port: 0, host: "127.0.0.1" });
    try {
      const { port } = app.server.address() as { port: number };
      const body = JSON.stringify(startWorkout().payload);
      const req = http.request({
        port,
        host: "127.0.0.1",
        method: "POST",
        path: "/v1/workouts",
        headers: { ...BEARER, "content-type": "application/json", "content-length": Buffer.byteLength(body) },
      });
      req.on("error", () => {});
      req.end(body);
      await until(() => entered() === 1);
      req.destroy();
      await new Promise((r) => setTimeout(r, 50));
      expect((await app.inject(patchMe)).statusCode).toBe(429); // still held
      g.open();
      await new Promise((r) => setTimeout(r, 50));
      expect((await app.inject(patchMe)).statusCode).toBe(200); // released via onSend
    } finally {
      await app.close();
    }
  });
});

describe("AC16 — L3 rejection log", () => {
  it("warn rate_limited layer user-inflight with the bound user_id", async () => {
    const { logger, lines } = capturingLogger();
    const { app } = await buildTestApp({ logger, rateLimits: limitsWith({ inflight: 0 }) });
    await app.inject(patchMe);
    const hit = lines.find((l) => l.msg === "rate_limited");
    expect(hit).toMatchObject({ level: 40, layer: "user-inflight" });
    const callerId = (await app.inject({ method: "GET", url: "/v1/me", headers: BEARER })).json().id as string;
    expect(hit?.user_id).toBe(callerId);
  });
});

describe("refactor 2 PR 1 §3.8 — inflight_underflow is logged", () => {
  it("a release that would drive a count below zero logs a warn", () => {
    const { logger, lines } = capturingLogger();
    const counter = new InflightCounter(4);
    const request = { user: { id: "u-1" }, log: logger } as unknown as FastifyRequest;
    counter.acquire(request);
    (counter as unknown as { counts: Map<string, number> }).counts.clear(); // the count is lost while the request is held
    counter.release(request);
    const underflow = lines.filter((l) => l.msg === "inflight_underflow");
    expect(underflow).toHaveLength(1);
    expect(underflow[0]).toMatchObject({ level: 40 });
  });
});

describe("refactor 2 PR 5 §2.4 — appendHook keeps a route's own hooks first", () => {
  const added = async () => {};

  it("a route with no hook gets [added]", () => {
    const route: { preHandler?: unknown } = {};
    appendHook(route, "preHandler", added);
    expect(route.preHandler).toEqual([added]);
  });

  it("a route with one hook (not an array) gets [existing, added]", () => {
    const existing = async () => {};
    const route: { onSend?: unknown } = { onSend: existing };
    appendHook(route, "onSend", added);
    expect(route.onSend).toEqual([existing, added]);
  });

  it("a route with an array of hooks gets [...existing, added], in order, in a new array", () => {
    const a = async () => {};
    const b = async () => {};
    const before = [a, b];
    const route: { preParsing?: unknown } = { preParsing: before };
    appendHook(route, "preParsing", added);
    expect(route.preParsing).toEqual([a, b, added]);
    expect(before).toEqual([a, b]);
  });

  it("only the named hook changes", () => {
    const other = async () => {};
    const route: { onResponse?: unknown; onSend?: unknown } = { onSend: other };
    appendHook(route, "onResponse", added);
    expect(route.onSend).toBe(other);
    expect(route.onResponse).toEqual([added]);
  });
});

describe("13.2 AC13 — telemetry takes no in-flight slot", () => {
  it("with every slot held by a write, a telemetry batch still answers 204", async () => {
    const { app, g, entered } = await gatedApp(1);
    const held = app.inject(startWorkout());
    await until(() => entered() === 1);
    const res = await app.inject({ method: "POST", url: "/v1/telemetry", headers: BEARER, payload: { events: [{ name: "profile_saved" }] } });
    expect(res.statusCode).toBe(204);
    expect((await app.inject(patchMe)).statusCode).toBe(429);
    g.open();
    expect((await held).statusCode).toBe(201);
    await app.close();
  });

  it("a telemetry batch never acquires a slot", async () => {
    const acquire = vi.spyOn(InflightCounter.prototype, "acquire");
    const { app } = await buildTestApp();
    expect((await app.inject({ method: "POST", url: "/v1/telemetry", headers: BEARER, payload: {} })).statusCode).toBe(204);
    expect(acquire).not.toHaveBeenCalled();
    expect((await app.inject(patchMe)).statusCode).toBe(200);
    expect(acquire).toHaveBeenCalledTimes(1);
    acquire.mockRestore();
    await app.close();
  });

  it("a route outside the telemetry group may not skip the slot", async () => {
    const Fastify = (await import("fastify")).default;
    const { registerRateLimits } = await import("../../src/plugins/rate-limit.js");
    const assemble = async () => {
      const app = Fastify();
      const limits = await registerRateLimits(app, limitsWith({}), { isProduction: false });
      await app.register(async (v1) => {
        limits.attachWriteLimits(v1);
        v1.post("/other", { schema: { hide: true }, config: { writeGroup: "me", skipInflight: true } }, async () => ({}));
      });
      return app.ready();
    };
    await expect(assemble()).rejects.toThrow(
      "Route POST /other declares config.skipInflight but is not in the telemetry group (Spec 13.2 AC13).",
    );
  });
});
