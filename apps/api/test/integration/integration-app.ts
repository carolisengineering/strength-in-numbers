import type { FastifyInstance } from "fastify";
import { buildApp, type BuildAppDeps } from "../../src/app.js";
import { checkDatabaseReady } from "../../src/db.js";
import { testConfig } from "../helpers/build-test-app.js";
import { appRepositories, type AppIntegrationDb } from "./helpers.js";

/*
 * Not in `helpers.ts`: this module loads the app, and the telemetry test imports `helpers.ts` but must load the app
 * only after telemetry starts.
 */

export interface IntegrationAppOptions {
  verifier: BuildAppDeps["tokenVerifier"];
  /** Required: a file passes `GENEROUS_LIMITS` or its own. */
  rateLimits: NonNullable<BuildAppDeps["rateLimits"]>;
  /** `false` unless given. */
  logger?: BuildAppDeps["logger"];
  /** `testConfig()` unless given. */
  config?: BuildAppDeps["config"];
}

/**
 * The real app on the restricted login (Spec 21.1 AC30): every repository from `appRepositories(db.app)`, and readiness
 * checked on `db.app`. Fixtures and assertions stay on `db.prisma`.
 */
export function makeIntegrationApp(db: AppIntegrationDb, opts: IntegrationAppOptions): Promise<FastifyInstance> {
  return buildApp({
    config: opts.config ?? testConfig(),
    logger: opts.logger ?? false,
    checkReadiness: () => checkDatabaseReady(db.app),
    tokenVerifier: opts.verifier,
    ...appRepositories(db.app),
    rateLimits: opts.rateLimits,
  });
}
