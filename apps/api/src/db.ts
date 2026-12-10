import { PrismaClient } from "@prisma/client";
import type { Logger } from "pino";
import type { Config } from "./config.js";
import type { PoolMetricsHandle, PoolMetricsSource } from "./telemetry/db-pool.js";
import type { TelemetryHandle } from "./telemetry/sdk.js";

import { resolveDatabaseUrl } from "./db/database-url.js";
import { logSecretsOf, maskSecrets } from "./db/owner-url.js";

/** Moved to `db/database-url.ts` (minor 416), which the owner-login module can import with no Prisma client. */
export { resolveDatabaseUrl };

/** Where Prisma's own warn and error lines go: the API's pino logger. */
export type PrismaLogSink = Pick<Logger, "warn" | "error">;

/**
 * A client for a raw `DATABASE_URL`: always through `resolveDatabaseUrl` (TLS + pool backfill). The API passes its
 * logger: Prisma's own warn and error lines go through pino, with the URL's secrets masked (minor 415); with no sink
 * Prisma prints nothing of its own (the owner commands, minor 1123).
 */
export function prismaFor(databaseUrl: string, sink?: PrismaLogSink): PrismaClient {
  const datasourceUrl = resolveDatabaseUrl(databaseUrl);
  if (!sink) return new PrismaClient({ datasourceUrl });
  const secrets = logSecretsOf(databaseUrl);
  // Plan Note 2: `$on` is typed only on a client built with event-log options, so this one is built as a local first.
  const client = new PrismaClient({
    datasourceUrl,
    log: [
      { emit: "event", level: "warn" },
      { emit: "event", level: "error" },
    ],
  });
  client.$on("warn", (e) => sink.warn({ prisma_target: e.target, message: maskSecrets(e.message, secrets) }, "prisma_warn"));
  client.$on("error", (e) => sink.error({ prisma_target: e.target, message: maskSecrets(e.message, secrets) }, "prisma_error"));
  return client;
}

export function createPrisma(config: Config, logger: PrismaLogSink): PrismaClient {
  return prismaFor(config.databaseUrl, logger);
}

export async function checkDatabaseReady(prisma: PrismaClient): Promise<void> {
  await prisma.$queryRaw`SELECT 1`;
}

/** Spec 13.3 AC6 — the pool size the URL asks for (`resolveDatabaseUrl` backfills 8), or `undefined` if absent or not a positive integer. */
export function connectionLimitOf(resolvedUrl: string): number | undefined {
  const raw = new URL(resolvedUrl).searchParams.get("connection_limit");
  if (raw === null || !/^\d+$/.test(raw)) return undefined;
  const limit = Number(raw);
  return limit > 0 ? limit : undefined;
}

/**
 * Spec 13.3 §6.3 — Prisma's pool numbers as a structural source for `telemetry/db-pool.ts`. `$metrics.json()` starts
 * the engine (and so opens a connection) when it isn't running, so `engineStarted` reads the library engine's own
 * `libraryStarted` flag: false before the first query and again after `$disconnect` (AC7). The flag is internal;
 * `prisma-metrics-guard.test.ts` pins it.
 */
export function poolMetricsSource(prisma: PrismaClient): PoolMetricsSource {
  return {
    engineStarted: () => (prisma as unknown as { _engine?: { libraryStarted?: unknown } })._engine?.libraryStarted === true,
    json: () => prisma.$metrics.json(),
  };
}

/** The pool metrics' handle, stopped by shutdown before `$disconnect` (minor 358); `undefined` with telemetry off. */
export function wirePoolMetrics(handle: TelemetryHandle | undefined, prisma: PrismaClient, databaseUrl: string): PoolMetricsHandle | undefined {
  if (!handle) return undefined;
  return handle.registerDbPool(poolMetricsSource(prisma), connectionLimitOf(resolveDatabaseUrl(databaseUrl)));
}
