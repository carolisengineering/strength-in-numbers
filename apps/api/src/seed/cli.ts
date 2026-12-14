/**
 * `pnpm --filter @sin/api run seed:catalog [catalog-dir]` (Spec 03.1 §6.3, §8, §11).
 *
 * Manual release step for M1: run right after `prisma migrate deploy`, against
 * the same `OWNER_DATABASE_URL` (direct Neon host, see the runbook). Idempotent — a
 * re-run with unchanged files reports everything `unchanged`.
 *
 * Catalog directory: first CLI arg, else `CATALOG_DIR`, else the checked-in
 * `apps/api/prisma/catalog/` (resolved relative to this file so it works from
 * both `src/` under tsx and `dist/` in the Docker image).
 *
 * Exit code 1 on any validation / append-only failure; the message names the
 * offending `catalog_key` when one row is to blame. Nothing is written in that
 * case — validation runs before the transaction and the transaction rolls back.
 */
import { fileURLToPath } from "node:url";
import { pino } from "pino";
import type { PrismaClient } from "@prisma/client";
import { prismaFor } from "../db.js";
import { redacted, resolveOwnerUrl, stackFrames } from "../db/owner-url.js";
import { isRunDirectly, logOwnerRefusal } from "../cli-support.js";
import { loadCatalog, seedCatalog, SeedError } from "./catalog.js";

const DEFAULT_CATALOG_DIR = fileURLToPath(
  new URL("../../prisma/catalog/", import.meta.url),
);

export async function main(argv: string[], env: NodeJS.ProcessEnv): Promise<number> {
  const log = pino({ level: env.LOG_LEVEL ?? "info" });
  const dir = argv[0] ?? env.CATALOG_DIR ?? DEFAULT_CATALOG_DIR;
  const owner = resolveOwnerUrl(env);
  if (!owner.ok) {
    logOwnerRefusal(log, owner);
    return 1;
  }
  const databaseUrl = owner.url;

  let prisma: PrismaClient | undefined;
  try {
    const catalog = await loadCatalog(dir);
    log.info(
      {
        dir,
        muscle_groups: catalog.muscleGroups.length,
        equipment: catalog.equipment.length,
        exercises: catalog.exercises.length,
      },
      "catalog files validated",
    );

    // #21: `prismaFor`, the one client factory (`records:rebuild` uses it too). Both commands build their client with no
    // log sink, so Prisma prints nothing of its own, and report a failure redacted (minor 1123). Resolving the
    // already-resolved URL again changes nothing (each backfill is only-if-absent).
    prisma = prismaFor(databaseUrl);
    const summary = await seedCatalog(prisma, catalog, log);
    log.info(
      {
        inserted: summary.inserted,
        updated: summary.updated,
        retired: summary.retired,
        unchanged: summary.unchanged,
        skipped: summary.skipped,
        revision_timestamp: summary.revisionTimestamp,
      },
      "catalog_seed_complete",
    );
    return 0;
  } catch (err) {
    if (err instanceof SeedError) {
      log.error({ catalog_key: err.catalogKey }, `seed aborted: ${err.message}`);
    } else {
      log.error({ stack: stackFrames(err, owner.secrets) }, `seed failed: ${redacted(err, owner.secrets)}`);
    }
    return 1;
  } finally {
    await prisma?.$disconnect();
  }
}

// Run when invoked directly (`node dist/seed/cli.js`, or via prisma/seed.ts).
if (isRunDirectly(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2), process.env);
}
