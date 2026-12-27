import { describe, expect, it, vi } from "vitest";
import { BEARER } from "../helpers/bearer.js";
import type * as AppEvents from "../../src/telemetry/app-events.js";

const EXAMPLE = { events: [{ name: "profile_saved" }], vitals: [{ vital: "LCP", value: 1800, form: "desktop" }] };

describe("13.2 AC18 — with no exporter the route still answers 204", () => {
  it("records into the no-op provider", async () => {
    const { buildTestApp } = await import("../helpers/build-test-app.js");
    const { app } = await buildTestApp();
    const res = await app.inject({ method: "POST", url: "/v1/telemetry", headers: BEARER, payload: EXAMPLE });
    expect(res.statusCode).toBe(204);
    await app.close();
  });
});

describe("13.2 AC14 — a failure still logs", () => {
  it("a handler that throws answers 500 and logs at error", async () => {
    vi.resetModules();
    vi.doMock("../../src/telemetry/app-events.js", async (importOriginal) => ({
      ...(await importOriginal<typeof AppEvents>()),
      recordBatch: () => {
        throw new Error("boom");
      },
    }));
    const { buildTestApp } = await import("../helpers/build-test-app.js");
    const { capturingLogger } = await import("../helpers/capturing-logger.js");
    const capture = capturingLogger();
    const { app } = await buildTestApp({ logger: capture.logger });
    const res = await app.inject({ method: "POST", url: "/v1/telemetry", headers: BEARER, payload: EXAMPLE });
    expect(res.statusCode).toBe(500);
    expect(capture.lines.some((l) => (l.level as number) >= 50)).toBe(true);
    await app.close();
    vi.doUnmock("../../src/telemetry/app-events.js");
  });
});
