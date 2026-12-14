/**
 * `pnpm --filter @sin/api run account:purge [--confirm] [--user <id>] [--skip-grace]`
 * (Spec 11 §6.4). An operator task (runbook "Account deletion requests"), not
 * a release step. Dry run unless `--confirm`. Against the direct-host
 * OWNER_DATABASE_URL, like `records:rebuild`. Logs ids and counts only — never email.
 *
 * Exit 1 on: a missing or rejected OWNER_DATABASE_URL, any unrecognized or repeated
 * argument, `--skip-grace` without `--user`, a `--user` target that was not
 * purged (or, in a dry run, not listed), or any account that failed.
 */
import { PrismaClient } from "@prisma/client";
import { pino } from "pino";
import { resolveOwnerUrl } from "../db/owner-url.js";
import { isRunDirectly, logOwnerRefusal, parseUserFlag, withOwnedClient } from "../cli-support.js";
import { runPurge, type PurgeOptions } from "./purge.js";
import { safeErrorFields } from "../util.js";

const USAGE = "usage: [--confirm] [--user <id>] [--skip-grace]";

export type PurgeArgs = { ok: true; options: PurgeOptions } | { ok: false; error: string };

/** The `parseRebuildArgs` idiom: anything unrecognized is an error, never
 * ignored — a mistyped flag must never widen a one-account run. */
export function parsePurgeArgs(argv: readonly string[]): PurgeArgs {
  let confirm = false;
  let skipGrace = false;
  let userId: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--") continue; // pnpm may forward it
    if (arg === "--confirm") {
      if (confirm) return { ok: false, error: "--confirm given more than once" };
      confirm = true;
      continue;
    }
    if (arg === "--skip-grace") {
      if (skipGrace) return { ok: false, error: "--skip-grace given more than once" };
      skipGrace = true;
      continue;
    }
    if (arg !== "--user" && !arg.startsWith("--user=")) return { ok: false, error: `unrecognized argument: ${arg} (${USAGE})` };
    const user = parseUserFlag(argv, i, userId !== undefined);
    if (!user.ok) return user;
    userId = user.userId;
    i = user.next;
  }
  if (skipGrace && userId === undefined) return { ok: false, error: "--skip-grace requires --user" };
  return { ok: true, options: { confirm, skipGrace, ...(userId !== undefined ? { userId } : {}) } };
}

export async function main(
  argv: string[],
  env: NodeJS.ProcessEnv,
  deps: { makePrisma?: (url: string) => PrismaClient } = {},
): Promise<number> {
  const log = pino({ level: env.LOG_LEVEL ?? "info" });
  const owner = resolveOwnerUrl(env);
  if (!owner.ok) {
    logOwnerRefusal(log, owner);
    return 1;
  }
  const args = parsePurgeArgs(argv);
  if (!args.ok) {
    log.error(args.error);
    return 1;
  }
  const url = owner.url;

  // A client with no `log` option (as `prismaFor` builds with no sink, minor 1123): Prisma prints none of its own error
  // lines, so a connect or login message, which can name the host or user, reaches the operator only through this
  // command's redacted report (minor 818).
  return withOwnedClient((u) => new PrismaClient({ datasourceUrl: u }), url, deps, async (prisma) => {
    try {
      const summary = await runPurge(prisma, log, args.options);
      return summary.failed > 0 || summary.targetMissed ? 1 : 0;
    } catch (err) {
      // The class and codes only: a Prisma connect/auth message can name the DB user and host.
      const { error_class, code, sqlstate } = safeErrorFields(err);
      log.error({ error_class, code, sqlstate }, "account purge failed");
      return 1;
    }
  });
}

// Run when invoked directly (`node dist/account/purge-cli.js`, or via scripts/purge-accounts.ts).
if (isRunDirectly(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2), process.env);
}
