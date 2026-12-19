import { context, propagation, trace } from "@opentelemetry/api";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { startTestTelemetry, stopTestTelemetry, type TelemetryHarness } from "../../helpers/telemetry.js";

const LISTENED = ["uncaughtException", "unhandledRejection", "beforeExit"] as const;

let h: TelemetryHarness;

beforeAll(() => {
  h = startTestTelemetry();
});

afterAll(async () => {
  await stopTestTelemetry(h);
});

describe("Spec 13.1 AC12 — the Sentry client leaves Spec 13.0's OpenTelemetry alone", () => {
  it("no new process listener, the same global providers, and no span or metric about Sentry", async () => {
    const contextManager = (context as unknown as { _getContextManager(): unknown })._getContextManager();
    const tracerProvider = trace.getTracerProvider();
    const propagator = (propagation as unknown as { _getGlobalPropagator(): unknown })._getGlobalPropagator();
    const listeners = LISTENED.map((name) => process.listenerCount(name));

    const { createSentrySender } = await import("../../../src/error-tracking/sentry.js");
    const { buildServerEvent } = await import("../../../src/error-tracking/event.js");
    const fetchImpl = vi.fn(async () => new Response(null, { status: 200 })) as unknown as typeof fetch;
    const sender = createSentrySender(
      { enabled: true, dsn: "https://k@o1.ingest.us.sentry.io/2", environment: "staging", release: undefined, bootCheck: false },
      () => {},
      { fetch: fetchImpl },
    );
    trace.getTracer("coexistence").startActiveSpan("work", (span) => {
      sender.send(buildServerEvent({ event: "request_error", err: new Error("x"), route: "/v1/x" }, { environment: "staging", release: undefined, suppressed: 0 }));
      span.end();
    });
    await sender.flush(2000);

    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(LISTENED.map((name) => process.listenerCount(name))).toEqual(listeners);
    expect(trace.getTracerProvider()).toBe(tracerProvider);
    expect((context as unknown as { _getContextManager(): unknown })._getContextManager()).toBe(contextManager);
    expect((propagation as unknown as { _getGlobalPropagator(): unknown })._getGlobalPropagator()).toBe(propagator);
    await h.handle.forceFlush();
    const spans = h.spans.getFinishedSpans();
    expect(spans.map((s) => s.name)).toContain("work");
    expect(JSON.stringify(spans.map((s) => ({ name: s.name, attributes: s.attributes })))).not.toMatch(/sentry/i);
    const collected = await h.reader.collect();
    expect(JSON.stringify(collected.resourceMetrics)).not.toMatch(/sentry/i);
  });
});
