import { afterEach, describe, expect, it, vi } from "vitest";

import type { ErrorTrackingConfig } from "../../../src/error-tracking/config.js";
import type { CaptureInput, ServerEvent } from "../../../src/error-tracking/event.js";
import { createErrorTracker, NOOP_TRACKER, runBootCheck, type EventSender, type LoadSender } from "../../../src/error-tracking/tracker.js";

const DSN = "https://k@o1.ingest.us.sentry.io/2";
const ON: Extract<ErrorTrackingConfig, { enabled: true }> = { enabled: true, dsn: DSN, environment: "staging", release: undefined, bootCheck: false };
const MIN = 60_000;

function recordingLogger() {
  const lines: Array<{ level: "info" | "warn"; fields: object; msg: string }> = [];
  return {
    lines,
    logger: {
      info: (fields: object, msg: string) => void lines.push({ level: "info", fields, msg }),
      warn: (fields: object, msg: string) => void lines.push({ level: "warn", fields, msg }),
    },
  };
}

function fakeSender(over: Partial<EventSender> = {}) {
  const sent: ServerEvent[] = [];
  let onSendFailed: () => void = () => {};
  const sender: EventSender = { send: (event) => void sent.push(event), flush: async () => true, ...over };
  const load = vi.fn<LoadSender>(async (_config, failed) => {
    onSendFailed = failed;
    return sender;
  });
  return { sent, load, failSend: () => onSendFailed() };
}

async function setup(opts: { sender?: Partial<EventSender>; config?: ErrorTrackingConfig } = {}) {
  let clock = 0;
  const { lines, logger } = recordingLogger();
  const fake = fakeSender(opts.sender);
  const tracker = await createErrorTracker({ config: opts.config ?? ON, logger, load: fake.load, now: () => clock });
  return { tracker, lines, ...fake, at: (ms: number) => void (clock = ms) };
}

const failure = (route = "/v1/workouts/:id"): CaptureInput => ({ event: "request_error", err: new TypeError("x"), route, slug: "internal" });

afterEach(() => {
  vi.useRealTimers();
});

describe("Spec 13.1 AC1, AC15 — off loads nothing; on says so once", () => {
  it("disabled: no load, the no-op tracker, one error_tracking_disabled line", async () => {
    const { tracker, lines, load } = await setup({ config: { enabled: false, reason: "no_dsn", bootCheck: false } });
    expect(load).not.toHaveBeenCalled();
    expect(tracker).toBe(NOOP_TRACKER);
    expect(lines).toEqual([{ level: "info", fields: { reason: "no_dsn" }, msg: "error_tracking_disabled" }]);
  });

  it("enabled: one error_tracking_enabled line, without the DSN", async () => {
    const { lines } = await setup({ config: { ...ON, release: "0123456789abcdef0123456789abcdef01234567" } });
    expect(lines).toEqual([
      { level: "info", fields: { environment: "staging", release: "0123456789abcdef0123456789abcdef01234567" }, msg: "error_tracking_enabled" },
    ]);
    expect(JSON.stringify(lines)).not.toContain(DSN);
  });

  it("with no load given, an enabled tracker loads sentry.ts itself", async () => {
    const { lines, logger } = recordingLogger();
    const tracker = await createErrorTracker({ config: ON, logger });
    expect(tracker).not.toBe(NOOP_TRACKER);
    expect(lines.map((l) => l.msg)).toEqual(["error_tracking_enabled"]);
  });

  it("sentry.ts is never imported while tracking is off, and is once it is on", async () => {
    vi.resetModules();
    let imported = 0;
    vi.doMock("../../../src/error-tracking/sentry.js", () => {
      imported += 1;
      return { createSentrySender: () => ({ send: () => {}, flush: async () => true }) };
    });
    try {
      const fresh = await import("../../../src/error-tracking/tracker.js");
      const { logger } = recordingLogger();
      await fresh.createErrorTracker({ config: { enabled: false, reason: "no_dsn", bootCheck: false }, logger });
      expect(imported).toBe(0);
      await fresh.createErrorTracker({ config: ON, logger });
      expect(imported).toBe(1);
    } finally {
      vi.doUnmock("../../../src/error-tracking/sentry.js");
      vi.resetModules();
    }
  });

  it("a load that rejects leaves the no-op tracker and one error_tracking_failed { stage: load } line", async () => {
    const { lines, logger } = recordingLogger();
    const tracker = await createErrorTracker({ config: ON, logger, load: async () => Promise.reject(new Error("broken package")) });
    expect(tracker).toBe(NOOP_TRACKER);
    expect(lines).toEqual([{ level: "warn", fields: { stage: "load" }, msg: "error_tracking_failed" }]);
  });
});

describe("Spec 13.1 AC11 — one event per fingerprint per 30 minutes, 20 an hour", () => {
  it("a repeat waits 30 minutes, then carries the count it dropped", async () => {
    const { tracker, sent, at } = await setup();
    tracker.capture(failure());
    at(30 * MIN - 1000);
    tracker.capture(failure());
    expect(sent).toHaveLength(1);
    at(30 * MIN);
    tracker.capture(failure());
    expect(sent).toHaveLength(2);
    expect(sent[1]!.tags.suppressed).toBe("1");
    expect(sent[0]!.tags).not.toHaveProperty("suppressed");
  });

  it("another route is another fingerprint and sends at once", async () => {
    const { tracker, sent } = await setup();
    tracker.capture(failure("/v1/a"));
    tracker.capture(failure("/v1/b"));
    expect(sent).toHaveLength(2);
  });

  it("the 21st distinct fingerprint in an hour waits until the first is an hour old; its drop counts and starts no window", async () => {
    const { tracker, sent, at } = await setup();
    for (let i = 0; i < 20; i += 1) {
      at(i * 1000);
      tracker.capture(failure(`/v1/r${i}`));
    }
    at(20 * 1000);
    tracker.capture(failure("/v1/late"));
    expect(sent).toHaveLength(20);
    at(60 * MIN);
    tracker.capture(failure("/v1/late"));
    expect(sent).toHaveLength(21);
    expect(sent[20]!.tags.suppressed).toBe("1");
  });

  it("fatal and boot-check events send at the cap and when repeated, and don't use up the 20", async () => {
    const { tracker, sent } = await setup();
    for (let i = 0; i < 20; i += 1) tracker.capture(failure(`/v1/r${i}`));
    for (const event of ["process_fatal", "process_fatal", "startup_failed", "sentry_boot_check"] as const) tracker.capture({ event });
    expect(sent).toHaveLength(24);
    const fresh = await setup();
    for (let i = 0; i < 5; i += 1) fresh.tracker.capture({ event: "process_fatal", origin: "uncaughtException" });
    for (let i = 0; i < 20; i += 1) fresh.tracker.capture(failure(`/v1/r${i}`));
    expect(fresh.sent).toHaveLength(25);
  });
});

describe("Spec 13.1 AC10 — a failure is swallowed and logged once an hour", () => {
  const throwingName = (): Error => {
    const err = new Error("x");
    Object.defineProperty(err, "name", {
      get() {
        throw new Error("name getter");
      },
    });
    return err;
  };

  it("a builder that throws, a send that throws and a reported send failure each log their stage, once an hour", async () => {
    const built = await setup();
    expect(() => built.tracker.capture({ event: "request_error", err: throwingName() })).not.toThrow();
    expect(built.lines.at(-1)).toEqual({ level: "warn", fields: { stage: "build" }, msg: "error_tracking_failed" });

    const throwing = await setup({
      sender: {
        send: () => {
          throw new Error("send blew up");
        },
      },
    });
    expect(() => throwing.tracker.capture(failure())).not.toThrow();
    expect(throwing.lines.at(-1)).toEqual({ level: "warn", fields: { stage: "send" }, msg: "error_tracking_failed" });

    const reported = await setup();
    reported.failSend();
    expect(reported.lines.at(-1)).toEqual({ level: "warn", fields: { stage: "send" }, msg: "error_tracking_failed" });
    const count = reported.lines.length;
    reported.at(59 * MIN);
    reported.failSend();
    expect(reported.lines).toHaveLength(count);
    reported.at(60 * MIN);
    reported.failSend();
    expect(reported.lines).toHaveLength(count + 1);
    expect(JSON.stringify([...built.lines, ...throwing.lines])).not.toMatch(/blew up|name getter/);
  });

  it("flush settles at its bound with a sender that never settles, and at once with one that rejects", async () => {
    vi.useFakeTimers();
    const stuck = await setup({ sender: { flush: () => new Promise(() => {}) } });
    let done = false;
    void stuck.tracker.flush(2000).then(() => void (done = true));
    await vi.advanceTimersByTimeAsync(1999);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toBe(true);

    const rejecting = await setup({ sender: { flush: () => Promise.reject(new Error("x")) } });
    let settled = false;
    void rejecting.tracker.flush(2000).then(() => void (settled = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(true);
  });
});

describe("Spec 13.1 AC13 — the boot check", () => {
  it("flag on and tracking on: one sentry_boot_check, flushed, then logged", async () => {
    const { tracker, sent, lines } = await setup();
    const flush = vi.spyOn(tracker, "flush");
    await runBootCheck(tracker, { ...ON, bootCheck: true }, { info: (f, m) => void lines.push({ level: "info", fields: f, msg: m }), warn: () => {} });
    expect(sent.map((e) => e.tags.event)).toEqual(["sentry_boot_check"]);
    expect(flush).toHaveBeenCalledOnce();
    expect(lines.at(-1)?.msg).toBe("error_tracking_boot_check");
  });

  it("flag off: nothing; flag on with tracking off: one warn and no capture", async () => {
    const { tracker, sent } = await setup();
    const quiet = recordingLogger();
    await runBootCheck(tracker, ON, quiet.logger);
    expect(sent).toEqual([]);
    expect(quiet.lines).toEqual([]);

    const capture = vi.spyOn(NOOP_TRACKER, "capture");
    await runBootCheck(NOOP_TRACKER, { enabled: false, reason: "no_dsn", bootCheck: true }, quiet.logger);
    expect(capture).not.toHaveBeenCalled();
    expect(quiet.lines).toEqual([{ level: "warn", fields: { reason: "no_dsn" }, msg: "error_tracking_boot_check_ignored" }]);
    capture.mockRestore();
  });
});
