import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { metricPoints, startTestTelemetry, stopTestTelemetry, type TelemetryHarness } from "../helpers/telemetry.js";
import { BEARER, BEARER_JSON } from "../helpers/bearer.js";

// Global Constraints: SDK first, THEN load anything that imports Fastify.
let h: TelemetryHarness;
beforeAll(() => {
  h = startTestTelemetry();
});
afterAll(async () => {
  await stopTestTelemetry(h);
});

const EXAMPLE = {
  events: [{ name: "set_logged", props: { modality: "weight_reps", setType: "working", edited: false, msToLog: 4120 } }],
  vitals: [{ vital: "INP", value: 168, form: "phone" }],
};

async function app(opts: Record<string, unknown> = {}) {
  const { buildTestApp } = await import("../helpers/build-test-app.js");
  return (await buildTestApp(opts)).app;
}
async function appNames(): Promise<string[]> {
  const { resourceMetrics } = await h.reader.collect();
  return resourceMetrics.scopeMetrics.flatMap((s) => s.metrics.flatMap((m) => (m.dataPoints.length > 0 ? [m.descriptor.name] : [])));
}
const post = (payload: unknown, headers: Record<string, string> = BEARER) => ({
  method: "POST" as const,
  url: "/v1/telemetry",
  headers,
  payload: payload as Record<string, unknown>,
});

describe("13.2 AC4 — the route answers by the schema", () => {
  it("needs a signed-in user", async () => {
    const a = await app();
    const res = await a.inject({ method: "POST", url: "/v1/telemetry", payload: EXAMPLE });
    expect(res.statusCode).toBe(401);
    await a.close();
  });

  it("a batch that parses is 204 with no body", async () => {
    const a = await app();
    const res = await a.inject(post(EXAMPLE));
    expect(res.statusCode).toBe(204);
    expect(res.body).toBe("");
    await a.close();
  });

  it("a batch that fails the schema or isn't JSON is 422, over 16 KB 413", async () => {
    const a = await app();
    const bad = await a.inject(post({ events: [{ name: "Bad" }] }));
    expect(bad.statusCode).toBe(422);
    expect(bad.json().type).toMatch(/validation-error$/);
    const malformed = await a.inject({ method: "POST", url: "/v1/telemetry", headers: BEARER_JSON, payload: "{" });
    expect(malformed.statusCode).toBe(422);
    expect(malformed.json().type).toMatch(/validation-error$/);
    const big = JSON.stringify({ events: [{ name: "x", props: { kind: "a".repeat(16_400) } }] });
    const tooBig = await a.inject({ method: "POST", url: "/v1/telemetry", headers: BEARER_JSON, payload: big });
    expect(tooBig.statusCode).toBe(413);
    await a.close();
  });

  it("an empty batch is 204 and records nothing", async () => {
    const a = await app();
    const before = (await appNames()).filter((n) => n.startsWith("sin_app_"));
    expect((await a.inject(post({}))).statusCode).toBe(204);
    expect((await a.inject(post({ events: [], vitals: [] }))).statusCode).toBe(204);
    expect((await appNames()).filter((n) => n.startsWith("sin_app_"))).toEqual(before);
    await a.close();
  });
});

describe("13.2 AC5, AC8 — a mixed batch counts its good items and its drops", () => {
  it("answers 204 and records both", async () => {
    const { METRIC_NAMES } = await import("../../src/telemetry/views.js");
    const a = await app();
    const res = await a.inject(post({ events: [{ name: "profile_saved" }, { name: "not_an_event" }] }));
    expect(res.statusCode).toBe(204);
    const events = await metricPoints(h.reader, METRIC_NAMES.appEvents);
    expect(events.some((p) => p.attributes.event === "profile_saved")).toBe(true);
    const drops = await metricPoints(h.reader, METRIC_NAMES.appDropped);
    expect(drops.some((p) => p.attributes.reason === "unknown_event")).toBe(true);
    await a.close();
  });
});

describe("13.2 AC14 — a telemetry request is quiet", () => {
  it("a 204 writes no info line, while PATCH /v1/me writes its request completed", async () => {
    const { capturingLogger } = await import("../helpers/capturing-logger.js");
    const capture = capturingLogger();
    const a = await app({ logger: capture.logger });
    expect((await a.inject(post(EXAMPLE))).statusCode).toBe(204);
    const telemetryLines = capture.lines.filter((l) => JSON.stringify(l).includes("/v1/telemetry") || l.msg === "request completed");
    expect(telemetryLines).toEqual([]);
    // A new user's sign-up line is the one info line allowed (code review): it is not a request line.
    expect(capture.lines.filter((l) => (l.level as number) <= 30 && l.msg !== "user_provisioned")).toEqual([]);
    expect((await a.inject({ method: "PATCH", url: "/v1/me", headers: BEARER, payload: { displayName: "x" } })).statusCode).toBe(200);
    expect(capture.lines.some((l) => l.msg === "request completed")).toBe(true);
    await a.close();
  });
});

describe("13.2 AC15 — no user in any series", () => {
  it("the same batch from two users gives the same attribute sets, with neither user's id", async () => {
    const { fakeVerifier, authContext } = await import("../helpers/fakes.js");
    const { METRIC_NAMES } = await import("../../src/telemetry/views.js");
    const a = await app({
      tokenVerifier: fakeVerifier((token) =>
        authContext({ authSub: `auth0|${token}`, claims: { sub: `auth0|${token}`, aud: "https://api.strengthinnumbers.app", exp: 9_999_999_999 } }),
      ),
    });
    const batch = { events: [{ name: "set_deleted", props: { modality: "duration", viaUndo: true } }] };
    expect((await a.inject(post(batch, { authorization: "Bearer lifter-a" }))).statusCode).toBe(204);
    expect((await a.inject(post(batch, { authorization: "Bearer lifter-b" }))).statusCode).toBe(204);
    const points = (await metricPoints(h.reader, METRIC_NAMES.appEvents)).filter((p) => p.attributes.event === "set_deleted");
    expect(points).toEqual([{ attributes: { event: "set_deleted", modality: "duration", via_undo: true }, value: 2 }]);
    expect(JSON.stringify(await h.reader.collect())).not.toMatch(/lifter-a|lifter-b/);
    await a.close();
  });
});

describe("13.2 AC4 — a refused batch is counted, with no user", () => {
  it("a 422, a malformed body and a 413 each add one bad_batch drop; a 401 and a 204 add none", async () => {
    const { METRIC_NAMES } = await import("../../src/telemetry/views.js");
    const a = await app();
    const badBatches = async () =>
      Number((await metricPoints(h.reader, METRIC_NAMES.appDropped)).find((p) => p.attributes.reason === "bad_batch")?.value ?? 0);
    const before = await badBatches();
    expect((await a.inject(post({ events: [{ name: "Bad" }] }))).statusCode).toBe(422);
    expect((await a.inject({ method: "POST", url: "/v1/telemetry", headers: BEARER_JSON, payload: "{" })).statusCode).toBe(422);
    const big = JSON.stringify({ events: [{ name: "x", props: { kind: "a".repeat(16_400) } }] });
    expect((await a.inject({ method: "POST", url: "/v1/telemetry", headers: BEARER_JSON, payload: big })).statusCode).toBe(413);
    expect(await badBatches()).toBe(before + 3);
    expect((await a.inject({ method: "POST", url: "/v1/telemetry", payload: EXAMPLE })).statusCode).toBe(401);
    expect((await a.inject(post(EXAMPLE))).statusCode).toBe(204);
    expect(await badBatches()).toBe(before + 3);
    const points = (await metricPoints(h.reader, METRIC_NAMES.appDropped)).filter((p) => p.attributes.reason === "bad_batch");
    expect(points.map((p) => Object.keys(p.attributes))).toEqual([["reason"]]);
    await a.close();
  });
});

describe("13.2 AC14 — a new user's first call still logs the sign-up", () => {
  it("POST /v1/telemetry as a brand-new user writes user_provisioned once, and a second call writes nothing", async () => {
    const { capturingLogger } = await import("../helpers/capturing-logger.js");
    const capture = capturingLogger();
    const a = await app({ logger: capture.logger });
    expect((await a.inject(post(EXAMPLE))).statusCode).toBe(204);
    expect(capture.lines.filter((l) => l.msg === "user_provisioned")).toHaveLength(1);
    expect((await a.inject(post(EXAMPLE))).statusCode).toBe(204);
    expect(capture.lines.filter((l) => l.msg === "user_provisioned")).toHaveLength(1);
    await a.close();
  });

  it("an app logger set to warn still keeps user_provisioned out", async () => {
    const { capturingLogger } = await import("../helpers/capturing-logger.js");
    const capture = capturingLogger({ level: "warn" });
    const a = await app({ logger: capture.logger });
    expect((await a.inject(post(EXAMPLE))).statusCode).toBe(204);
    expect(capture.lines.filter((l) => l.msg === "user_provisioned")).toEqual([]);
    await a.close();
  });
});
