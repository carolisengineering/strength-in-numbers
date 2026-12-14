import { afterEach, describe, expect, it, vi } from "vitest";
import { createFatalHandler } from "../../src/process-fatal.js";
import { createLogger } from "../../src/logging.js";
import { capturingLogger } from "../helpers/capturing-logger.js";
import { testConfig } from "../helpers/build-test-app.js";

const PINO_FATAL = 60;

/** Mimics `@prisma/client`'s known-request error without importing the generated client. */
class PrismaClientKnownRequestError extends Error {
  code = "P2010";
  clientVersion = "6.19.3";
  meta = { code: "40P01", message: "row text leak-probe@example.com" };
  constructor() {
    super("Raw query failed: row text leak-probe@example.com");
    this.name = "PrismaClientKnownRequestError";
  }
}

describe("refactor 2 PR 1 §3.3 — a crash leaves a line", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("logs one fatal process_fatal line with origin and err, flushes telemetry, then exits 1", async () => {
    const { logger, lines } = capturingLogger({ level: "trace" });
    const order: string[] = [];
    const exit = vi.fn<(code: number) => void>(() => void order.push("exit"));
    const telemetry = { shutdown: vi.fn(async () => void order.push("flush")) };

    await createFatalHandler({ logger, telemetry, exit })("unhandledRejection", new TypeError("boom"));

    const fatal = lines.filter((l) => l.msg === "process_fatal");
    expect(fatal).toHaveLength(1);
    expect(fatal[0]).toMatchObject({ level: PINO_FATAL, origin: "unhandledRejection", err: { type: "TypeError" } });
    expect(order).toEqual(["flush", "exit"]);
    expect(exit).toHaveBeenCalledWith(1);
  });

  it("a Prisma error is scrubbed in that line", async () => {
    const raw: string[] = [];
    const logger = createLogger(testConfig(), { write: (s: string) => raw.push(s) });
    const exit = vi.fn<(code: number) => void>();

    await createFatalHandler({ logger, exit })("uncaughtException", new PrismaClientKnownRequestError());

    const text = raw.join("");
    expect(text).toContain("process_fatal");
    expect(text).toContain("40P01");
    expect(text).not.toContain("leak-probe@example.com");
    expect(exit).toHaveBeenCalledWith(1);
  });

  it("a non-Error reason is logged by its class only, never its value", async () => {
    const raw: string[] = [];
    const logger = createLogger(testConfig(), { write: (s: string) => raw.push(s) });
    const exit = vi.fn<(code: number) => void>();

    await createFatalHandler({ logger, exit })("unhandledRejection", { token: "eyJ.SECRET.sig", note: "someone@example.com" });

    const line = JSON.parse(raw.join("")) as Record<string, unknown>;
    expect(line).toMatchObject({ msg: "process_fatal", origin: "unhandledRejection", reason_class: "Object" });
    expect(line).not.toHaveProperty("err");
    expect(raw.join("")).not.toContain("SECRET");
    expect(raw.join("")).not.toContain("someone@example.com");
    expect(exit).toHaveBeenCalledWith(1);
  });

  it("onFatal runs once, before the flush, so the server stops taking requests while the line is flushed", async () => {
    const { logger } = capturingLogger({ level: "trace" });
    const order: string[] = [];
    const exit = vi.fn<(code: number) => void>(() => void order.push("exit"));
    let release!: () => void;
    const telemetry = { shutdown: () => new Promise<void>((resolve) => (release = () => (order.push("flush"), resolve()))) };
    const onFatal = vi.fn(() => void order.push("onFatal"));

    const fatal = createFatalHandler({ logger, telemetry, exit, onFatal, telemetryTimeoutMs: 10_000 });
    const first = fatal("uncaughtException", new Error("x"));
    expect(order).toEqual(["onFatal"]);
    await fatal("uncaughtException", new Error("again"));
    release();
    await first;
    expect(onFatal).toHaveBeenCalledTimes(1);
    expect(order).toEqual(["onFatal", "exit", "flush", "exit"]);
  });

  it("an onFatal that throws still logs, flushes and exits 1", async () => {
    const { logger, lines } = capturingLogger({ level: "trace" });
    const exit = vi.fn<(code: number) => void>();
    await createFatalHandler({
      logger,
      exit,
      onFatal: () => {
        throw new Error("server already closed");
      },
    })("uncaughtException", new Error("x"));
    expect(lines.filter((l) => l.msg === "process_fatal")).toHaveLength(1);
    expect(exit).toHaveBeenCalledWith(1);
  });

  it("a telemetry flush that never settles still exits 1 after the timeout", async () => {
    vi.useFakeTimers();
    const { logger } = capturingLogger({ level: "trace" });
    const exit = vi.fn<(code: number) => void>();
    const telemetry = { shutdown: () => new Promise<void>(() => {}) };

    const done = createFatalHandler({ logger, telemetry, exit, telemetryTimeoutMs: 50 })("uncaughtException", new Error("x"));
    await vi.advanceTimersByTimeAsync(49);
    expect(exit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await done;
    expect(exit).toHaveBeenCalledWith(1);
  });

  it("a second call while the first is flushing exits at once and logs no second line", async () => {
    const { logger, lines } = capturingLogger({ level: "trace" });
    const exit = vi.fn<(code: number) => void>();
    let release!: () => void;
    const telemetry = { shutdown: () => new Promise<void>((resolve) => (release = resolve)) };

    const fatal = createFatalHandler({ logger, telemetry, exit, telemetryTimeoutMs: 10_000 });
    const first = fatal("unhandledRejection", new Error("first"));
    await fatal("uncaughtException", new Error("second"));

    expect(exit).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(1);
    expect(lines.filter((l) => l.msg === "process_fatal")).toHaveLength(1);

    release();
    await first;
  });
});
