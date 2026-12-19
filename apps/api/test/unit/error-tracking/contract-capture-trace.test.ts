import { Writable } from "node:stream";

import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { CaptureInput } from "../../../src/error-tracking/event.js";
import { BEARER } from "../../helpers/bearer.js";
import { startTestTelemetry, stopTestTelemetry, type TelemetryHarness } from "../../helpers/telemetry.js";

// Spec 13.0's rule: the SDK starts first, THEN anything that imports Fastify loads.
let h: TelemetryHarness;
let app: FastifyInstance;
let base: string;
const logLines: Record<string, unknown>[] = [];
const captured: CaptureInput[] = [];

beforeAll(async () => {
  h = startTestTelemetry();
  const { buildTestApp, testConfig } = await import("../../helpers/build-test-app.js");
  const { FakeWorkoutRepository } = await import("../../helpers/fakes.js");
  const { createLogger } = await import("../../../src/logging.js");
  const sink = new Writable({
    write(chunk, _enc, cb) {
      for (const line of String(chunk).split("\n").filter(Boolean)) logLines.push(JSON.parse(line));
      cb();
    },
  });
  const workoutRepository = Object.assign(new FakeWorkoutRepository(), {
    getWorkoutById: async () => {
      throw new Error("boom");
    },
  });
  ({ app } = await buildTestApp({
    logger: createLogger(testConfig(), sink),
    workoutRepository,
    errorTracker: { capture: (input) => void captured.push(input), flush: async () => {} },
  }));
  await app.listen({ port: 0, host: "127.0.0.1" });
  const addr = app.server.address();
  base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
});

afterAll(async () => {
  await app?.close();
  await stopTestTelemetry(h);
});

describe("Spec 13.1 §5.2 — the capture's traceId is the log line's trace_id", () => {
  it("with telemetry on and a sampled span", async () => {
    const res = await fetch(`${base}/v1/workouts/01900000-0000-7000-8000-0000000000aa`, { headers: BEARER });
    expect(res.status).toBe(500);
    const line = logLines.find((l) => l.msg === "request_error");
    expect(line?.trace_id).toMatch(/^[0-9a-f]{32}$/);
    expect(captured).toHaveLength(1);
    expect(captured[0]!.traceId).toBe(line!.trace_id);
    // Final review: the span id too, so the event's trace context is this request's.
    expect(captured[0]!.spanId).toMatch(/^[0-9a-f]{16}$/);
    expect(captured[0]!.spanId).toBe(line!.span_id);
  });
});
