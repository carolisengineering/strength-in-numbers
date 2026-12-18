import { loadConfig } from "./config.js";
import { buildApp } from "./app.js";
import { createLogger } from "./logging.js";
import { createPrisma, checkDatabaseReady, wirePoolMetrics } from "./db.js";
import { createScopedDb } from "./db/scoped.js";
import { assertLoginCannotBypassRls, loginFactsLogFields, UnsafeDatabaseLoginError } from "./db/login-check.js";
import { warnIfRlsDisabled } from "./db/rls.js";
import { createTokenVerifier } from "./auth/verify.js";
import { createRepositories } from "./repositories/index.js";
import { createGracefulShutdown } from "./shutdown.js";
import { createFatalHandler } from "./process-fatal.js";
import { reportStartupFailure } from "./startup-failure.js";
import { getTelemetryHandle } from "./telemetry/handle.js";
import { parseErrorTrackingEnv } from "./error-tracking/config.js";
import { createErrorTracker, NOOP_TRACKER, runBootCheck, type ErrorTracker } from "./error-tracking/tracker.js";

/**
 * Composition root (Spec 01 §6.4). Loads config fail-fast, wires the real
 * collaborators, installs signal handlers, and binds the port.
 */
/** Set once the logger exists, so a later boot failure is also a log line (refactor 2 PR 1 §3.4). */
let bootLogger: ReturnType<typeof createLogger> | undefined;
/**
 * Spec 13.1: the no-op tracker until Sentry has loaded, then the real one. Everything holds `errorTracker`, which
 * forwards to whichever it is now, so the crash handlers installed before the load still capture after it.
 */
let tracker: ErrorTracker = NOOP_TRACKER;
const errorTracker: ErrorTracker = {
  capture: (input) => tracker.capture(input),
  flush: (ms) => tracker.flush(ms),
};

async function main(): Promise<void> {
  const config = loadConfig(process.env);

  const logger = createLogger(config);
  bootLogger = logger;
  // Refactor 2 PR 1 §3.3: a crash leaves a scrubbed line and flushes telemetry instead of Node's plain-text printer.
  // While it flushes, the server takes no new connections, and a shutdown signal still exits 1.
  let crashed = false;
  const listener: { stopAccepting?: () => void } = {}; // set once the app exists
  const fatal = createFatalHandler({
    logger,
    telemetry: getTelemetryHandle(),
    errorTracker,
    onFatal: () => {
      crashed = true;
      listener.stopAccepting?.();
    },
  });
  process.on("unhandledRejection", (reason) => void fatal("unhandledRejection", reason));
  process.on("uncaughtException", (err) => void fatal("uncaughtException", err));

  // Spec 13.1 AC1: off unless configured, and then Sentry loads here, after the crash handlers. AC13: the boot check
  // sends its one event before the database checks, well before `listen`.
  const errorTrackingConfig = parseErrorTrackingEnv(process.env);
  tracker = await createErrorTracker({ config: errorTrackingConfig, logger });
  await runBootCheck(errorTracker, errorTrackingConfig, logger);

  const prisma = createPrisma(config, logger);
  const poolMetrics = wirePoolMetrics(getTelemetryHandle(), prisma, config.databaseUrl); // Spec 13.3: only when telemetry is on
  // Spec 21.1 AC25: before anything can listen, refuse a login that could bypass row-level security. No opt-out.
  try {
    logger.info(loginFactsLogFields(await assertLoginCannotBypassRls(prisma)), "db_login_checked");
  } catch (err) {
    if (err instanceof UnsafeDatabaseLoginError) logger.error(loginFactsLogFields(err.facts), "db_login_checked");
    throw err;
  }
  // Spec 21.1: the boot check ignores whether RLS is on (D5), so a kill switch left off after an incident shows here.
  await warnIfRlsDisabled(prisma, logger);
  // Spec 21.1 AC20: every repository gets the scoped handle, never the bare client ("who is asking" on every call).
  const db = createScopedDb(prisma);

  const app = await buildApp({
    config,
    logger,
    checkReadiness: () => checkDatabaseReady(prisma),
    tokenVerifier: createTokenVerifier({
      issuer: config.auth0.issuer,
      audience: config.auth0.audience,
      claimNamespace: config.auth0.claimNamespace,
      jwksUri: config.auth0.jwksUri,
    }),
    ...createRepositories(db),
    errorTracker,
  });

  // Closing the listener refuses new connections; requests already in flight finish or are cut off by the exit.
  listener.stopAccepting = () => void app.server.close();
  // Minor 358: the pool metrics stop before the pool closes, so a collection cut off by `$disconnect` isn't reported.
  const shutdown = createGracefulShutdown({
    app,
    prisma,
    logger,
    telemetry: getTelemetryHandle(),
    beforeDisconnect: () => poolMetrics?.stop(),
    crashed: () => crashed,
    errorTracker,
  });
  process.on("SIGTERM", (s) => void shutdown(s));
  process.on("SIGINT", (s) => void shutdown(s));

  await app.listen({ port: config.port, host: "0.0.0.0" });
  logger.info({ port: config.port, env: config.nodeEnv }, "api_listening");
}

main().catch(async (err: unknown) => {
  // A ConfigError fails fast, before a port is bound (Spec 01 criterion 2); it comes before the logger, so it is the
  // stderr line alone. Spec 13.1 AC6: otherwise the failure is captured and flushed first, and the exit comes after.
  try {
    await reportStartupFailure(err, bootLogger, (text) => process.stderr.write(text), errorTracker);
  } finally {
    process.exit(1);
  }
});
