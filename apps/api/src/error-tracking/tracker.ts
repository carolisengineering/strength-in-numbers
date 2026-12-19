/**
 * Spec 13.1 §6.6: the error tracker. It decides what is sent (one event per fingerprint per 30 minutes, at most 20 an
 * hour, fatal and boot-check events exempt), keeps every failure of its own out of the caller's way, and bounds every
 * flush. Off unless the config says on, and then Sentry's package is loaded with a dynamic `import()` only (AC1).
 */
import type { ErrorTrackingConfig } from "./config.js";
import { buildServerEvent, fingerprintOf, type CaptureInput, type ErrorEventName, type ServerEvent } from "./event.js";

export interface ErrorTracker {
  /** Never throws, never waits: the event is built and handed to the sender, which queues the send. */
  capture(input: CaptureInput): void;
  /** Waits for queued sends for at most `ms`. Never rejects. */
  flush(ms: number): Promise<void>;
}

export const NOOP_TRACKER: ErrorTracker = {
  capture() {},
  async flush() {},
};

/** The one thing that talks to Sentry (`sentry.ts`). */
export interface EventSender {
  send(event: ServerEvent): void;
  flush(ms: number): Promise<unknown>;
}

export type LoadSender = (config: Extract<ErrorTrackingConfig, { enabled: true }>, onSendFailed: () => void) => Promise<EventSender>;

interface TrackerLogger {
  info(o: object, m: string): void;
  warn(o: object, m: string): void;
}

/** Spec 13.1 AC6, AC7: how long a crash, a failed boot or a shutdown waits for the send. */
export const ERROR_FLUSH_MS = 2_000;

const FINGERPRINT_WINDOW_MS = 30 * 60_000;
const HOUR_MS = 60 * 60_000;
const HOURLY_CAP = 20;
/** Spec 13.1 AC11: sent whatever the window and the cap say, and not counted toward the cap. */
const UNCAPPED = new Set<ErrorEventName>(["process_fatal", "startup_failed", "sentry_boot_check"]);

/**
 * Spec 13.1 AC1: Sentry's package is loaded only here, and only once tracking is on. A tracker that can't load it is
 * the no-op tracker, logged as a failed load, so a broken package can't stop the API.
 */
const loadSentrySender: LoadSender = async (config, onSendFailed) => (await import("./sentry.js")).createSentrySender(config, onSendFailed);

export async function createErrorTracker(deps: {
  config: ErrorTrackingConfig;
  logger: TrackerLogger;
  load?: LoadSender;
  now?: () => number;
}): Promise<ErrorTracker> {
  const { config, logger } = deps;
  const now = deps.now ?? Date.now;
  if (!config.enabled) {
    logger.info({ reason: config.reason }, "error_tracking_disabled");
    return NOOP_TRACKER;
  }

  let lastFailureLog: number | undefined;
  /** AC10: one `error_tracking_failed` line an hour, never the error's text. */
  const failed = (stage: "load" | "build" | "send"): void => {
    try {
      const t = now();
      if (lastFailureLog !== undefined && t - lastFailureLog < HOUR_MS) return;
      lastFailureLog = t;
      logger.warn({ stage }, "error_tracking_failed");
    } catch {
      // A logger that throws can't take a request down with it.
    }
  };

  let sender: EventSender;
  try {
    sender = await (deps.load ?? loadSentrySender)(config, () => failed("send"));
  } catch {
    failed("load");
    return NOOP_TRACKER;
  }
  logger.info({ environment: config.environment, release: config.release }, "error_tracking_enabled");

  /** Per fingerprint: when it was last sent, and how many were dropped since. */
  const fingerprints = new Map<string, { lastSent: number | undefined; dropped: number }>();
  /** When each capped event of the last hour was sent, oldest first. */
  const sentTimes: number[] = [];

  const opts = (suppressed: number) => ({ environment: config.environment, release: config.release, suppressed });

  function sendNow(event: ServerEvent): void {
    try {
      sender.send(event);
    } catch {
      failed("send");
    }
  }

  return {
    capture(input) {
      let event: ServerEvent;
      try {
        if (UNCAPPED.has(input.event)) {
          event = buildServerEvent(input, opts(0));
        } else {
          const t = now();
          const key = JSON.stringify(fingerprintOf(input));
          const entry = fingerprints.get(key) ?? { lastSent: undefined, dropped: 0 };
          fingerprints.set(key, entry);
          while (sentTimes.length > 0 && t - sentTimes[0]! >= HOUR_MS) sentTimes.shift();
          const inWindow = entry.lastSent !== undefined && t - entry.lastSent < FINGERPRINT_WINDOW_MS;
          if (inWindow || sentTimes.length >= HOURLY_CAP) {
            // A drop by the cap counts toward `suppressed` but doesn't start the fingerprint's window.
            entry.dropped += 1;
            return;
          }
          event = buildServerEvent(input, opts(entry.dropped));
          entry.lastSent = t;
          entry.dropped = 0;
          sentTimes.push(t);
        }
      } catch {
        failed("build");
        return;
      }
      sendNow(event);
    },

    async flush(ms) {
      // Not `unref()`'d, unlike `flushTelemetry`'s: this timer holds the process open while a send is stuck, so a failed
      // boot reaches its own `process.exit(1)`. An unref'd timer let Node end the process first, with exit code 0, which
      // the host reads as a clean stop (Spec 13.1 AC6, Review focus 1).
      let timer: NodeJS.Timeout | undefined;
      try {
        await Promise.race([
          Promise.resolve()
            .then(() => sender.flush(ms))
            .catch(() => undefined),
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, ms);
          }),
        ]);
      } catch {
        // A flush never rejects.
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

/** Spec 13.1 AC13: with `SENTRY_BOOT_CHECK=1`, one `sentry_boot_check` event, flushed before the server listens. */
export async function runBootCheck(tracker: ErrorTracker, config: ErrorTrackingConfig, logger: TrackerLogger): Promise<void> {
  if (!config.bootCheck) return;
  if (!config.enabled) {
    logger.warn({ reason: config.reason }, "error_tracking_boot_check_ignored");
    return;
  }
  tracker.capture({ event: "sentry_boot_check" });
  await tracker.flush(ERROR_FLUSH_MS);
  logger.info({ environment: config.environment }, "error_tracking_boot_check");
}
