import { afterEach, describe, it, expect, vi } from "vitest";
import { createErrorTracker, ERROR_FLUSH_MS, type ErrorTracker } from "../../src/error-tracking/tracker.js";
import { createGracefulShutdown } from "../../src/shutdown.js";

describe("createGracefulShutdown (Criterion 13)", () => {
  it("drains the app, then closes the pool, then exits 0", async () => {
    const order: string[] = [];
    const app = {
      close: vi.fn(async () => {
        await new Promise((r) => setTimeout(r, 5));
        order.push("app.close");
      }),
    };
    const prisma = {
      $disconnect: vi.fn(async () => {
        order.push("prisma.$disconnect");
      }),
    };
    const exit = vi.fn<(code: number) => void>();

    await createGracefulShutdown({ app, prisma, exit })("SIGTERM");

    expect(order).toEqual(["app.close", "prisma.$disconnect"]);
    expect(exit).toHaveBeenCalledWith(0);
  });

  it("does not start a second drain; a second signal forces exit(1)", async () => {
    let releaseClose!: () => void;
    const app = {
      close: vi.fn(
        () => new Promise<void>((resolve) => (releaseClose = resolve)),
      ),
    };
    const prisma = { $disconnect: vi.fn(async () => {}) };
    const exit = vi.fn<(code: number) => void>();

    const shutdown = createGracefulShutdown({
      app,
      prisma,
      exit,
      drainTimeoutMs: 10_000,
    });

    const first = shutdown("SIGTERM"); // starts draining, awaits close()
    await shutdown("SIGINT"); // second signal → force exit
    expect(exit).toHaveBeenCalledWith(1);
    expect(app.close).toHaveBeenCalledTimes(1);

    releaseClose();
    await first;
  });

  it("forces exit(1) when the drain exceeds drainTimeoutMs", async () => {
    const app = { close: vi.fn(() => new Promise<void>(() => {})) }; // never resolves
    const prisma = { $disconnect: vi.fn(async () => {}) };
    const exit = vi.fn<(code: number) => void>();

    await createGracefulShutdown({ app, prisma, exit, drainTimeoutMs: 25 })(
      "SIGTERM",
    );

    expect(exit).toHaveBeenCalledWith(1);
    expect(prisma.$disconnect).not.toHaveBeenCalled();
  });

  it("exits 1 when draining throws", async () => {
    const app = {
      close: vi.fn(async () => {
        throw new Error("drain failed");
      }),
    };
    const prisma = { $disconnect: vi.fn(async () => {}) };
    const exit = vi.fn<(code: number) => void>();

    await createGracefulShutdown({ app, prisma, exit })("SIGTERM");

    expect(prisma.$disconnect).not.toHaveBeenCalled();
    expect(exit).toHaveBeenCalledWith(1);
  });
});

describe("AC12 — telemetry flush on shutdown", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("still flushes telemetry when the drain times out, then exits 1", async () => {
    const app = { close: vi.fn(() => new Promise<void>(() => {})) };
    const prisma = { $disconnect: vi.fn(async () => {}) };
    const telemetry = { shutdown: vi.fn(async () => {}) };
    const exit = vi.fn<(code: number) => void>();

    await createGracefulShutdown({ app, prisma, telemetry, exit, drainTimeoutMs: 25 })("SIGTERM");

    expect(telemetry.shutdown).toHaveBeenCalledOnce();
    expect(exit).toHaveBeenCalledWith(1);
  });

  it("still flushes telemetry when draining throws, then exits 1", async () => {
    const app = {
      close: vi.fn(async () => {
        throw new Error("drain failed");
      }),
    };
    const prisma = { $disconnect: vi.fn(async () => {}) };
    const telemetry = { shutdown: vi.fn(async () => {}) };
    const exit = vi.fn<(code: number) => void>();

    await createGracefulShutdown({ app, prisma, telemetry, exit })("SIGTERM");

    expect(telemetry.shutdown).toHaveBeenCalledOnce();
    expect(exit).toHaveBeenCalledWith(1);
  });

  it("flushes telemetry after the drain and the pool close, then exits 0", async () => {
    const order: string[] = [];
    const app = { close: vi.fn(async () => void order.push("app.close")) };
    const prisma = { $disconnect: vi.fn(async () => void order.push("prisma.$disconnect")) };
    const telemetry = { shutdown: vi.fn(async () => void order.push("telemetry.shutdown")) };
    const exit = vi.fn<(code: number) => void>();

    await createGracefulShutdown({ app, prisma, telemetry, exit })("SIGTERM");

    expect(order).toEqual(["app.close", "prisma.$disconnect", "telemetry.shutdown"]);
    expect(exit).toHaveBeenCalledWith(0);
  });

  it("a hung flush is abandoned after telemetryTimeoutMs; still exits 0 with a warn (Review Focus 5)", async () => {
    // A fake clock: the line logs the time left, so a real millisecond passing first made it 19 (minor 1370).
    vi.useFakeTimers();
    const app = { close: vi.fn(async () => {}) };
    const prisma = { $disconnect: vi.fn(async () => {}) };
    const telemetry = { shutdown: vi.fn(() => new Promise<void>(() => {})) };
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const exit = vi.fn<(code: number) => void>();

    void createGracefulShutdown({ app, prisma, telemetry, logger, exit, telemetryTimeoutMs: 20 })("SIGTERM");
    await vi.advanceTimersByTimeAsync(19);
    expect(exit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    expect(exit).toHaveBeenCalledWith(0);
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ telemetry_timeout_ms: 20 }), expect.stringMatching(/telemetry/));
  });

  it("a failing flush still exits 0 with a warn", async () => {
    const telemetry = { shutdown: vi.fn(async () => { throw new Error("export failed"); }) };
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const exit = vi.fn<(code: number) => void>();
    await createGracefulShutdown({
      app: { close: vi.fn(async () => {}) },
      prisma: { $disconnect: vi.fn(async () => {}) },
      telemetry, logger, exit,
    })("SIGTERM");
    expect(exit).toHaveBeenCalledWith(0);
    expect(logger.warn).toHaveBeenCalled();
  });

  it("without telemetry the sequence is unchanged", async () => {
    const order: string[] = [];
    const exit = vi.fn<(code: number) => void>();
    await createGracefulShutdown({
      app: { close: vi.fn(async () => void order.push("app.close")) },
      prisma: { $disconnect: vi.fn(async () => void order.push("prisma.$disconnect")) },
      exit,
    })("SIGTERM");
    expect(order).toEqual(["app.close", "prisma.$disconnect"]);
    expect(exit).toHaveBeenCalledWith(0);
  });
});

describe("minor 358 — pool metrics stop before the pool closes", () => {
  it("beforeDisconnect runs once, right before $disconnect", async () => {
    const order: string[] = [];
    const app = { close: vi.fn(async () => void order.push("app.close")) };
    const prisma = { $disconnect: vi.fn(async () => void order.push("prisma.$disconnect")) };
    const exit = vi.fn<(code: number) => void>();
    await createGracefulShutdown({ app, prisma, exit, beforeDisconnect: () => void order.push("pool metrics stop") })("SIGTERM");
    expect(order).toEqual(["app.close", "pool metrics stop", "prisma.$disconnect"]);
    expect(exit).toHaveBeenCalledWith(0);
  });

  it("Review Focus 5: with telemetry off (no beforeDisconnect), shutdown still disconnects and exits 0", async () => {
    const app = { close: vi.fn(async () => {}) };
    const prisma = { $disconnect: vi.fn(async () => {}) };
    const exit = vi.fn<(code: number) => void>();
    await createGracefulShutdown({ app, prisma, exit })("SIGTERM");
    expect(prisma.$disconnect).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(0);
  });
});

describe("refactor 2 PR 1 §3.6 — shutdown_started is the first line", () => {
  it("logs info shutdown_started { signal } first; a second signal logs no second one", async () => {
    let releaseClose!: () => void;
    const app = { close: vi.fn(() => new Promise<void>((resolve) => (releaseClose = resolve))) };
    const prisma = { $disconnect: vi.fn(async () => {}) };
    const exit = vi.fn<(code: number) => void>();
    const calls: [string, unknown, string | undefined][] = [];
    const logger = {
      info: (obj: unknown, msg?: string) => calls.push(["info", obj, msg]),
      warn: (obj: unknown, msg?: string) => calls.push(["warn", obj, msg]),
      error: (obj: unknown, msg?: string) => calls.push(["error", obj, msg]),
    };

    const shutdown = createGracefulShutdown({ app, prisma, exit, logger, drainTimeoutMs: 10_000 });
    const first = shutdown("SIGTERM");
    expect(calls[0]).toEqual(["info", { signal: "SIGTERM" }, "shutdown_started"]);

    await shutdown("SIGINT");
    expect(calls.filter((c) => c[2] === "shutdown_started")).toHaveLength(1);
    expect(calls.some((c) => c[2] === "shutdown_forced")).toBe(true);

    releaseClose();
    await first;
  });
});

describe("refactor 2 PR 1 review — a shutdown during a crash exits 1", () => {
  it("a clean drain still exits 1 once the process has crashed", async () => {
    const app = { close: vi.fn(async () => {}) };
    const prisma = { $disconnect: vi.fn(async () => {}) };
    const exit = vi.fn<(code: number) => void>();
    await createGracefulShutdown({ app, prisma, exit, crashed: () => true })("SIGTERM");
    expect(exit).toHaveBeenCalledWith(1);
    expect(exit).not.toHaveBeenCalledWith(0);
  });

  it("without a crash a clean drain exits 0, as before", async () => {
    const app = { close: vi.fn(async () => {}) };
    const prisma = { $disconnect: vi.fn(async () => {}) };
    const exit = vi.fn<(code: number) => void>();
    await createGracefulShutdown({ app, prisma, exit, crashed: () => false })("SIGTERM");
    expect(exit).toHaveBeenCalledWith(0);
  });
});

describe("Spec 13.1 AC7 — shutdown flushes the tracker after the drain and the disconnect, before telemetry", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  function recordingTracker(order: string[], flush: (ms: number) => Promise<void> = async () => {}): ErrorTracker {
    return {
      capture: () => {},
      flush: async (ms) => {
        order.push(`tracker ${ms}`);
        await flush(ms);
      },
    };
  }

  const cases = [
    ["clean", { close: async () => {} }, 0],
    ["drain timed out", { close: () => new Promise<void>(() => {}) }, 1],
    ["failed", { close: async () => Promise.reject(new Error("close failed")) }, 1],
  ] as const;

  it.each(cases)("%s", async (_name, app, code) => {
    const order: string[] = [];
    const prisma = { $disconnect: async () => void order.push("disconnect") };
    const telemetry = { shutdown: async () => void order.push("telemetry") };
    const exit = vi.fn<(c: number) => void>(() => void order.push("exit"));
    await createGracefulShutdown({ app, prisma, telemetry, errorTracker: recordingTracker(order), exit, drainTimeoutMs: 20 })("SIGTERM");
    const expected = code === 0 ? ["disconnect", `tracker ${ERROR_FLUSH_MS}`, "telemetry", "exit"] : [`tracker ${ERROR_FLUSH_MS}`, "telemetry", "exit"];
    expect(order).toEqual(expected);
    expect(exit).toHaveBeenCalledWith(code);
  });

  it("the tracker and telemetry share the 5 s: a tracker that takes 2 s leaves telemetry 3 s", async () => {
    vi.useFakeTimers();
    const order: string[] = [];
    const tracker = recordingTracker(order, (ms) => new Promise((r) => setTimeout(r, ms)));
    const telemetry = { shutdown: () => new Promise<void>(() => {}) };
    const exit = vi.fn<(c: number) => void>();
    const warn = vi.fn();
    void createGracefulShutdown({ app: { close: async () => {} }, prisma: { $disconnect: async () => {} }, telemetry, errorTracker: tracker, exit, logger: { info: () => {}, warn, error: () => {} } })("SIGTERM");
    await vi.advanceTimersByTimeAsync(4_999);
    expect(exit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(exit).toHaveBeenCalledWith(0);
    expect(warn).toHaveBeenCalledWith({ telemetry_timeout_ms: 3_000 }, "telemetry_flush_timed_out");
  });

  it("with both stuck, the whole flush ends at 5 s, as before", async () => {
    vi.useFakeTimers();
    const tracker = await createErrorTracker({
      config: { enabled: true, dsn: "https://k@o1.ingest.us.sentry.io/2", environment: "staging", release: undefined, bootCheck: false },
      logger: { info: () => {}, warn: () => {} },
      load: async () => ({ send: () => {}, flush: () => new Promise(() => {}) }),
    });
    const exit = vi.fn<(c: number) => void>();
    void createGracefulShutdown({ app: { close: async () => {} }, prisma: { $disconnect: async () => {} }, telemetry: { shutdown: () => new Promise<void>(() => {}) }, errorTracker: tracker, exit })("SIGTERM");
    await vi.advanceTimersByTimeAsync(4_999);
    expect(exit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(exit).toHaveBeenCalledWith(0);
  });
});
