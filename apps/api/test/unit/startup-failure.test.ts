import { describe, expect, it, vi } from "vitest";
import { ConfigError } from "../../src/config.js";
import type { CaptureInput } from "../../src/error-tracking/event.js";
import { ERROR_FLUSH_MS, type ErrorTracker } from "../../src/error-tracking/tracker.js";
import { reportStartupFailure, startupFailureMessage } from "../../src/startup-failure.js";

describe("#119 — one startup-failure message for server.ts and the telemetry bootstrap", () => {
  it("a ConfigError prints its message alone (Spec 01 criterion 2)", () => {
    const err = new ConfigError(["PORT: is required"]);
    expect(startupFailureMessage(err)).toBe(`${err.message}\n`);
  });

  it("any other Error prints 'Fatal startup error:' with its stack", () => {
    const err = new Error("exporter exploded");
    expect(startupFailureMessage(err)).toBe(`Fatal startup error: ${err.stack}\n`);
  });

  it("a wrapped error keeps its causes, as Node's own printer showed them", () => {
    const root = new Error("connect ECONNREFUSED");
    const mid = new Error("exporter setup failed", { cause: root });
    const err = new Error("telemetry failed", { cause: mid });
    expect(startupFailureMessage(err)).toBe(
      `Fatal startup error: ${err.stack}\nCaused by: ${mid.stack}\nCaused by: ${root.stack}\n`,
    );
  });

  it("a non-Error cause is stringified, and a cause cycle stops", () => {
    const err = new Error("outer", { cause: "socket hang up" });
    expect(startupFailureMessage(err)).toBe(`Fatal startup error: ${err.stack}\nCaused by: socket hang up\n`);
    const a = new Error("a");
    const b = new Error("b", { cause: a });
    (a as { cause?: unknown }).cause = b;
    expect(startupFailureMessage(b)).toBe(`Fatal startup error: ${b.stack}\nCaused by: ${a.stack}\n`);
  });

  it("a non-Error value is stringified", () => {
    expect(startupFailureMessage("nope")).toBe("Fatal startup error: nope\n");
  });
});

describe("refactor 2 PR 1 §3.4 — a boot failure after the logger exists is also a log line", () => {
  function fakeLogger() {
    const calls: [unknown, string][] = [];
    return { calls, logger: { fatal: (obj: unknown, msg: string) => void calls.push([obj, msg]) } };
  }

  it("with a logger: one fatal startup_failed { err }, and the stderr line is still written", async () => {
    const { calls, logger } = fakeLogger();
    const written: string[] = [];
    const err = new Error("listen EADDRINUSE");
    await reportStartupFailure(err, logger, (s) => void written.push(s));
    expect(calls).toEqual([[{ err }, "startup_failed"]]);
    expect(written).toEqual([startupFailureMessage(err)]);
  });

  it("a ConfigError before the logger exists logs nothing and writes the stderr line", async () => {
    const written: string[] = [];
    const err = new ConfigError(["PORT: is required"]);
    await reportStartupFailure(err, undefined, (s) => void written.push(s));
    expect(written).toEqual([`${err.message}\n`]);
  });
});

describe("Spec 13.1 AC6 — a failed boot is captured after its lines, then flushed", () => {
  function recording(order: string[]) {
    const captured: CaptureInput[] = [];
    const tracker: ErrorTracker = {
      capture: (input) => {
        order.push("capture");
        captured.push(input);
      },
      flush: vi.fn(async (ms: number) => void order.push(`flush ${ms}`)),
    };
    return { tracker, captured };
  }

  it("with a logger: the line, the stderr line, then startup_failed { origin: startup } and the flush", async () => {
    const order: string[] = [];
    const { tracker, captured } = recording(order);
    const err = new Error("db down");
    await reportStartupFailure(err, { fatal: () => void order.push("line") }, () => void order.push("stderr"), tracker);
    expect(order).toEqual(["line", "stderr", "capture", `flush ${ERROR_FLUSH_MS}`]);
    expect(captured).toEqual([{ event: "startup_failed", err, origin: "startup" }]);
  });

  it("with no logger (a ConfigError) nothing is captured", async () => {
    const order: string[] = [];
    const { tracker, captured } = recording(order);
    await reportStartupFailure(new ConfigError(["PORT: is required"]), undefined, () => void order.push("stderr"), tracker);
    expect(order).toEqual(["stderr"]);
    expect(captured).toEqual([]);
  });
});
