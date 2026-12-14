/**
 * Graceful shutdown (Spec 01 §6.4, criterion 13).
 *
 * On SIGTERM/SIGINT: stop accepting, drain in-flight requests (`app.close()`)
 * with a bounded timeout, close the DB pool (`prisma.$disconnect()`), flush
 * telemetry (bounded, Spec 13.0 AC12), exit 0.
 * If the drain overruns the timeout or fails, flush telemetry (still bounded)
 * and exit non-zero; a second signal while draining forces an immediate
 * non-zero exit. Either way we exit before the platform's SIGKILL.
 */

export interface ClosableApp {
  close(): Promise<void>;
}

export interface DisconnectablePool {
  $disconnect(): Promise<void>;
}

export interface ShutdownLogger {
  info(obj: unknown, msg?: string): void;
  warn(obj: unknown, msg?: string): void;
  error(obj: unknown, msg?: string): void;
}

export interface TelemetryFlusher {
  shutdown(): Promise<void>;
}

export interface GracefulShutdownDeps {
  app: ClosableApp;
  prisma: DisconnectablePool;
  telemetry?: TelemetryFlusher;
  logger?: ShutdownLogger;
  exit?: (code: number) => void;
  /** Max time to wait for in-flight requests to drain (default 10 s). */
  drainTimeoutMs?: number;
  /** Max time to wait for the telemetry flush (default 5 s); a hang never blocks exit. */
  telemetryTimeoutMs?: number;
  /** True once the process has crashed (`process-fatal.ts`): every exit is then 1, a clean drain included. */
  crashed?: () => boolean;
  /** Runs once, right before `prisma.$disconnect()`: stops the pool metrics, so a collection cut off by it isn't reported (minor 358). */
  beforeDisconnect?: () => void;
}

const DEFAULT_DRAIN_TIMEOUT_MS = 10_000;
const DEFAULT_TELEMETRY_TIMEOUT_MS = 5_000;

/** Spec 13.0 AC12: a bounded telemetry flush; a hang or a failure never blocks the exit. Also used by `process-fatal.ts`. */
export async function flushTelemetry(
  telemetry: TelemetryFlusher,
  timeoutMs: number,
  logger: ShutdownLogger | undefined,
): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), timeoutMs);
    timer.unref?.();
  });
  try {
    const outcome = await Promise.race([
      telemetry.shutdown().then(() => "flushed" as const),
      deadline,
    ]);
    if (outcome === "timeout") {
      logger?.warn({ telemetry_timeout_ms: timeoutMs }, "telemetry flush timed out — exiting anyway");
    }
  } catch (err) {
    logger?.warn({ err }, "telemetry flush failed — exiting anyway");
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function createGracefulShutdown(
  deps: GracefulShutdownDeps,
): (signal: NodeJS.Signals) => Promise<void> {
  const rawExit = deps.exit ?? ((code: number) => process.exit(code));
  // Refactor 2 PR 1 review: a SIGTERM during a crash's flush must not report the crash as a clean exit.
  const exit = (code: number): void => rawExit(deps.crashed?.() === true ? 1 : code);
  const drainTimeoutMs = deps.drainTimeoutMs ?? DEFAULT_DRAIN_TIMEOUT_MS;
  let draining = false;

  return async (signal: NodeJS.Signals): Promise<void> => {
    if (draining) {
      deps.logger?.warn({ signal }, "second shutdown signal — forcing exit");
      exit(1);
      return;
    }
    draining = true;
    // Refactor 2 PR 1 §3.6: first, so a drain cut off by a kill still leaves a trace.
    deps.logger?.info({ signal }, "shutdown_started");

    const flush = async (): Promise<void> => {
      if (!deps.telemetry) return;
      await flushTelemetry(
        deps.telemetry,
        deps.telemetryTimeoutMs ?? DEFAULT_TELEMETRY_TIMEOUT_MS,
        deps.logger,
      );
    };

    let timer: NodeJS.Timeout | undefined;
    const drainDeadline = new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => resolve("timeout"), drainTimeoutMs);
      timer.unref?.();
    });

    try {
      const outcome = await Promise.race([
        deps.app.close().then(() => "drained" as const),
        drainDeadline,
      ]);

      if (outcome === "timeout") {
        deps.logger?.error(
          { signal, drain_timeout_ms: drainTimeoutMs },
          "drain timed out — forcing exit",
        );
        // The spans of the requests that hung are the ones most worth keeping.
        await flush();
        exit(1);
        return;
      }

      deps.beforeDisconnect?.();
      await deps.prisma.$disconnect();
      await flush();
      deps.logger?.info({ signal }, "graceful shutdown complete");
      exit(0);
    } catch (err) {
      deps.logger?.error({ err, signal }, "graceful shutdown failed");
      await flush();
      exit(1);
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
}
