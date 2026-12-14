/**
 * `pnpm --filter @sin/api run records:rebuild [--user <id>]` (Spec 07.0 §6.5, §11).
 *
 * Manual release step after `prisma migrate deploy`, against the same
 * OWNER_DATABASE_URL (direct Neon host — runbook B4 / B5a). Idempotent, and safe
 * against live traffic: it takes the same per-user lock as the finish and
 * delete paths. Logs ids and counts only — never record values.
 *
 * Exit code 1 on a missing or rejected OWNER_DATABASE_URL, any argument other than
 * `--user <id>` / `--user=<id>`, or any failure;
 * a failed user's transaction rolls back and earlier users stay rebuilt.
 */
import { pino } from "pino";
import type { PrismaClient } from "@prisma/client";
import { prismaFor } from "../db.js";
import { redacted, resolveOwnerUrl, stackFrames } from "../db/owner-url.js";
import { isRunDirectly, logOwnerRefusal, parseUserFlag } from "../cli-support.js";
import { rebuildRecords } from "./rebuild.js";

export type RebuildArgs = { ok: true; userId: string | undefined } | { ok: false; error: string };

/**
 * The only accepted forms are no arguments, `--user <id>` and `--user=<id>`.
 * Anything else is an error rather than ignored: a mistyped flag must never
 * silently widen a one-user repair into a rebuild of every user.
 */
export function parseRebuildArgs(argv: readonly string[]): RebuildArgs {
  let userId: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--") continue; // `pnpm run records:rebuild -- --user <id>` may forward it
    if (arg !== "--user" && !arg.startsWith("--user=")) {
      return { ok: false, error: `unrecognized argument: ${arg} (usage: [--user <id>])` };
    }
    const user = parseUserFlag(argv, i, userId !== undefined);
    if (!user.ok) return user;
    userId = user.userId;
    i = user.next;
  }
  return { ok: true, userId };
}

export async function main(argv: string[], env: NodeJS.ProcessEnv): Promise<number> {
  const log = pino({ level: env.LOG_LEVEL ?? "info" });
  const owner = resolveOwnerUrl(env);
  if (!owner.ok) {
    logOwnerRefusal(log, owner);
    return 1;
  }
  const databaseUrl = owner.url;
  const args = parseRebuildArgs(argv);
  if (!args.ok) {
    log.error(args.error);
    return 1;
  }

  let prisma: PrismaClient | undefined;
  try {
    // #21: the one client factory, with no log sink, so Prisma prints nothing of its own (minor 1123). Resolving the
    // already-resolved URL again changes nothing (each backfill is only-if-absent).
    prisma = prismaFor(databaseUrl);
    const summary = await rebuildRecords(prisma, log, { userId: args.userId });
    log.info({ users: summary.users, records: summary.records }, "records_rebuild_complete");
    return 0;
  } catch (err) {
    log.error({ stack: stackFrames(err, owner.secrets) }, `records rebuild failed: ${redacted(err, owner.secrets)}`);
    return 1;
  } finally {
    await prisma?.$disconnect();
  }
}

// Run when invoked directly (`node dist/records/cli.js`, or via scripts/rebuild-records.ts).
if (isRunDirectly(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2), process.env);
}
