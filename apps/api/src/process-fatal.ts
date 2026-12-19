import { ERROR_FLUSH_MS, type ErrorTracker } from "./error-tracking/tracker.js";
import { flushTelemetry, type TelemetryFlusher } from "./shutdown.js";
import { errorClass } from "./util.js";

/**
 * Refactor 2 PR 1 §3.3: an unhandled rejection or an uncaught exception leaves one structured line through the
 * scrubbing logger (Node's own printer writes plain, unscrubbed text), flushes telemetry with shutdown's bounded flush,
 * and exits 1. It does not drain: after an uncaught exception the process state is suspect, so it only stops taking
 * new connections (`onFatal`). A second call while the first is flushing exits at once. No Fastify import.
 */

export type FatalOrigin = "unhandledRejection" | "uncaughtException";

export interface FatalHandlerDeps {
  logger: { fatal(obj: object, msg: string): void };
  telemetry?: TelemetryFlusher;
  /**
   * Runs once, right after the line and before the flush: `server.ts` stops accepting connections there and marks the
   * process crashed, so no request is served on suspect state during the flush and a SIGTERM in that window still
   * exits 1. A throw from it is ignored: the line, the flush and the exit come first.
   */
  onFatal?: () => void;
  /** Spec 13.1 AC6: the crash is captured after `onFatal` and flushed (2 s at most) before telemetry. */
  errorTracker?: ErrorTracker;
  /** Max time to wait for the telemetry flush (default 5 s, as shutdown). */
  telemetryTimeoutMs?: number;
  exit?: (code: number) => void;
}

const DEFAULT_TELEMETRY_TIMEOUT_MS = 5_000;

export function createFatalHandler(deps: FatalHandlerDeps): (origin: FatalOrigin, err: unknown) => Promise<void> {
  const exit = deps.exit ?? ((code: number) => process.exit(code));
  let handling = false;

  return async (origin, err) => {
    if (handling) {
      exit(1);
      return;
    }
    handling = true;
    // A rejection reason need not be an Error, and the `err` serializer passes a non-Error through as it is (it could be
    // any value the app held), so that one is logged by its class alone.
    deps.logger.fatal(err instanceof Error ? { err, origin } : { reason_class: errorClass(err), origin }, "process_fatal");
    try {
      deps.onFatal?.();
    } catch {
      // Ignored: see `onFatal`.
    }
    if (deps.errorTracker) {
      // The event reads a non-Error only by its class, as the line does.
      deps.errorTracker.capture({ event: "process_fatal", err, origin });
      await deps.errorTracker.flush(ERROR_FLUSH_MS);
    }
    if (deps.telemetry) {
      await flushTelemetry(deps.telemetry, deps.telemetryTimeoutMs ?? DEFAULT_TELEMETRY_TIMEOUT_MS, undefined);
    }
    exit(1);
  };
}
