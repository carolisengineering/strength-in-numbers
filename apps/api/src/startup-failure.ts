import { ConfigError } from "./config.js";

const errorText = (err: unknown): string => (err instanceof Error ? (err.stack ?? err.message) : String(err));

/**
 * The one stderr line for a boot that fails (#119): server.ts and the telemetry bootstrap both print this, then
 * exit 1. A ConfigError is fail-fast config (Spec 01 criterion 2) and prints its message alone. Any other error
 * prints its stack and each `cause` below it, as Node's own uncaught-error printer did (a cycle stops). No Fastify
 * import: telemetry/register.ts loads this before server.ts.
 */
export function startupFailureMessage(err: unknown): string {
  if (err instanceof ConfigError) return `${err.message}\n`;
  let out = `Fatal startup error: ${errorText(err)}\n`;
  const seen = new Set<unknown>([err]);
  for (let cause = err instanceof Error ? err.cause : undefined; cause !== undefined && !seen.has(cause); ) {
    seen.add(cause);
    out += `Caused by: ${errorText(cause)}\n`;
    cause = cause instanceof Error ? cause.cause : undefined;
  }
  return out;
}

/**
 * Refactor 2 PR 1 §3.4: `main`'s catch. When the failure came after the logger existed, it is also a `fatal`
 * `startup_failed` line through the scrubbing logger; the stderr line (#119) is written either way.
 */
export function reportStartupFailure(
  err: unknown,
  logger: { fatal(obj: object, msg: string): void } | undefined,
  write: (text: string) => void,
): void {
  logger?.fatal({ err }, "startup_failed");
  write(startupFailureMessage(err));
}
