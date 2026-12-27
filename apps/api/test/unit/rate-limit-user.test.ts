import Fastify, { type FastifyInstance } from "fastify";
import { describe, expect, it } from "vitest";
import { registerRateLimits, WRITE_GROUPS, type WriteGroup } from "../../src/plugins/rate-limit.js";
import { authContext, fakeVerifier } from "../helpers/fakes.js";
import { buildTestApp, GENEROUS_LIMITS, limitsWith, RATE_LIMITS } from "../helpers/build-test-app.js";
import { capturingLogger } from "../helpers/capturing-logger.js";

const A = { authorization: "Bearer token-a" };
const B = { authorization: "Bearer token-b" };
const verifier = fakeVerifier((t) => authContext({ authSub: `auth0|${t}`, email: `${t}@ex.com` }));
const ID = "00000000-0000-7000-8000-000000000001";

/** Spec 05.2 §6.2 — every /v1 write route and its group. */
const ROUTES: [WriteGroup, "POST" | "PUT" | "PATCH" | "DELETE", string][] = [
  ["sets", "POST", `/v1/workout-exercises/${ID}/sets`],
  ["sets", "PATCH", `/v1/sets/${ID}`],
  ["sets", "DELETE", `/v1/sets/${ID}`],
  ["workouts", "POST", "/v1/workouts"],
  ["workouts", "PATCH", `/v1/workouts/${ID}`],
  ["workouts", "DELETE", `/v1/workouts/${ID}`],
  ["workouts", "POST", `/v1/workouts/${ID}/exercises`],
  ["workouts", "PATCH", `/v1/workout-exercises/${ID}`],
  ["workouts", "DELETE", `/v1/workout-exercises/${ID}`],
  ["exercises", "POST", "/v1/exercises"],
  ["exercises", "PATCH", `/v1/exercises/${ID}`],
  ["exercises", "POST", `/v1/exercises/${ID}/fork`],
  ["exercises", "DELETE", `/v1/exercises/${ID}`],
  ["routines", "POST", "/v1/routines"],
  ["routines", "PUT", `/v1/routines/${ID}`],
  ["routines", "DELETE", `/v1/routines/${ID}`],
  ["me", "PATCH", "/v1/me"],
  ["telemetry", "POST", "/v1/telemetry"],
];
const call = (method: string, url: string, headers: Record<string, string> = A) => ({
  method: method as "POST",
  url,
  headers: { ...headers, "content-type": "application/json" },
  payload: "{}",
});

describe("§6.1 — every write route is in its §6.2 group", () => {
  it.each(WRITE_GROUPS)("with only %s at 0, exactly that group's routes are 429", async (group) => {
    const { app } = await buildTestApp({ tokenVerifier: verifier, rateLimits: limitsWith({ groups: { [group]: 0 } }) });
    for (const [g, method, url] of ROUTES) {
      const res = await app.inject(call(method, url));
      if (g === group) expect(res.statusCode, `${method} ${url}`).toBe(429);
      else expect(res.statusCode, `${method} ${url}`).not.toBe(429);
    }
  });
});

describe("§6.1 — app assembly fails for a misdeclared route", () => {
  async function scope(register: (v1: FastifyInstance) => void) {
    const app = Fastify();
    const limits = await registerRateLimits(app, GENEROUS_LIMITS, { isProduction: false });
    await app.register(async (v1) => {
      limits.attachWriteLimits(v1);
      register(v1);
    });
    return app.ready();
  }
  it("a write route with no writeGroup", async () => {
    await expect(scope((v1) => v1.post("/x", { schema: { hide: true } }, async () => ({})))).rejects.toThrow(
      /writeGroup/,
    );
  });
  it("a GET route with a writeGroup", async () => {
    await expect(
      scope((v1) => v1.get("/x", { schema: { hide: true }, config: { writeGroup: "sets" } }, async () => ({}))),
    ).rejects.toThrow(/writeGroup/);
  });
});

describe("AC3 — routes in one group share one counter", () => {
  it("POST then PATCH then DELETE on sets with sets=2 → the third is 429", async () => {
    const { app } = await buildTestApp({ tokenVerifier: verifier, rateLimits: limitsWith({ groups: { sets: 2 } }) });
    expect((await app.inject(call("POST", ROUTES[0]![2]))).statusCode).not.toBe(429);
    expect((await app.inject(call("PATCH", ROUTES[1]![2]))).statusCode).not.toBe(429);
    expect((await app.inject(call("DELETE", ROUTES[2]![2]))).statusCode).toBe(429);
  });
});

describe("AC3 / D14 — a write whose body fails to parse still counts", () => {
  it("unparsable JSON is rejected, and still spends the group: the next one is 429", async () => {
    const { app } = await buildTestApp({ tokenVerifier: verifier, rateLimits: limitsWith({ groups: { sets: 1 } }) });
    const broken = { ...call("PATCH", `/v1/sets/${ID}`), payload: "{" };
    const first = await app.inject(broken);
    expect(first.statusCode).toBeGreaterThanOrEqual(400);
    expect(first.statusCode).not.toBe(429);
    expect((await app.inject(broken)).statusCode).toBe(429);
  });
});

describe("AC4 — groups and users are isolated", () => {
  it("exhausting exercises leaves the same user's sets usable and user B's exercises usable", async () => {
    const { app } = await buildTestApp({ tokenVerifier: verifier, rateLimits: limitsWith({ groups: { exercises: 1 } }) });
    await app.inject(call("POST", "/v1/exercises"));
    expect((await app.inject(call("POST", "/v1/exercises"))).statusCode).toBe(429);
    expect((await app.inject(call("PATCH", `/v1/sets/${ID}`))).statusCode).not.toBe(429);
    expect((await app.inject(call("POST", "/v1/exercises", B))).statusCode).not.toBe(429);
  });
});

describe("AC5 — reads carry no per-user limit", () => {
  it("every write group at 0, GET still 200", async () => {
    const { app } = await buildTestApp({
      tokenVerifier: verifier,
      rateLimits: limitsWith({ groups: { sets: 0, workouts: 0, exercises: 0, me: 0 } }),
    });
    expect((await app.inject(call("PATCH", "/v1/me"))).statusCode).toBe(429);
    expect((await app.inject({ method: "GET", url: "/v1/me", headers: A })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: "/v1/exercises", headers: A })).statusCode).toBe(200);
  });
});

describe("AC12 — an L2 429 exposes Retry-After to the browser", () => {
  it("cross-origin 429 carries ACAO + Access-Control-Expose-Headers with Retry-After", async () => {
    const { app } = await buildTestApp({ tokenVerifier: verifier, rateLimits: limitsWith({ groups: { me: 0 } }) });
    const res = await app.inject(call("PATCH", "/v1/me", { ...A, origin: "http://localhost:5173" }));
    expect(res.statusCode).toBe(429);
    expect(res.headers["access-control-allow-origin"]).toBe("http://localhost:5173");
    expect(String(res.headers["access-control-expose-headers"]).toLowerCase()).toContain("retry-after");
  });
});

describe("AC16 — L2 rejection log names the user and group", () => {
  it("warn rate_limited layer user-rate, group, the bound user_id; no ip", async () => {
    const { logger, lines } = capturingLogger();
    const { app } = await buildTestApp({ logger, tokenVerifier: verifier, rateLimits: limitsWith({ groups: { me: 0 } }) });
    await app.inject(call("PATCH", "/v1/me"));
    const hit = lines.find((l) => l.msg === "rate_limited");
    expect(hit).toMatchObject({ level: 40, layer: "user-rate", group: "me" });
    const callerId = (await app.inject(call("GET", "/v1/me"))).json().id as string;
    expect(hit?.user_id).toBe(callerId);
    expect(hit).not.toHaveProperty("ip");
  });
});

describe("Spec 09 AC25 — routines group at 30", () => {
  it("the 31st routine write in a window is 429; a GET is not counted", async () => {
    const { app } = await buildTestApp({ tokenVerifier: verifier, rateLimits: limitsWith({ groups: { routines: 30 } }) });
    for (let i = 0; i < 30; i += 1) {
      expect((await app.inject(call("POST", "/v1/routines"))).statusCode, `write ${i + 1}`).toBe(422);
    }
    expect((await app.inject(call("POST", "/v1/routines"))).statusCode).toBe(429);
    expect((await app.inject({ method: "GET", url: "/v1/routines", headers: A })).statusCode).toBe(200);
  });
});

describe("13.2 AC12 — telemetry has its own budget", () => {
  it("the 31st post in a minute is 429, and the same user's set write is untouched", async () => {
    // sets: 1, so the set write passes only if no telemetry post spent the set budget.
    const { app } = await buildTestApp({ tokenVerifier: verifier, rateLimits: limitsWith({ groups: { telemetry: 30, sets: 1 } }) });
    const telemetry = { ...call("POST", "/v1/telemetry"), payload: JSON.stringify({ events: [{ name: "profile_saved" }] }) };
    for (let i = 0; i < 30; i += 1) expect((await app.inject(telemetry)).statusCode).toBe(204);
    const limited = await app.inject(telemetry);
    expect(limited.statusCode).toBe(429);
    expect(limited.json().type).toMatch(/rate-limited$/);
    expect((await app.inject(call("PATCH", `/v1/sets/${ID}`))).statusCode).not.toBe(429);
    expect(RATE_LIMITS.groups.telemetry).toBe(30);
  });
});
