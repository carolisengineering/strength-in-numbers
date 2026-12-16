import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";
import { isUserId } from "@sin/core";
import type { Logger } from "pino";
import type { OwnerUrl } from "./db/owner-url.js";

/**
 * Pieces the five owner commands (`seed:catalog`, `records:rebuild`, `account:purge`, `db:rls`, `db:app-role`) share.
 * Each command keeps its own argument loop, flags and order of checks; these are only the lines they wrote out the same
 * way. `db:rls`, `db:app-role` and `account:purge` share `ownerClient`; `records:rebuild` and `seed:catalog` keep their
 * own client factory.
 */

/** A plain-text command's output: `out` to stdout, `err` to stderr, each text written as given (its newline included). */
export interface CliIo {
  out(s: string): void;
  err(s: string): void;
}

/** The process's own stdout / stderr, the commands' default `CliIo`. */
export const stdIo: CliIo = {
  out: (s) => void process.stdout.write(s),
  err: (s) => void process.stderr.write(s),
};

/**
 * The owner client `db:rls`, `db:app-role` and `account:purge` make when no client is injected: Prisma's defaults, only
 * the URL set. `records:rebuild` and `seed:catalog` build theirs with `errorFormat: "minimal"`, so they keep their own.
 */
export function ownerClient(url: string): PrismaClient {
  return new PrismaClient({ datasourceUrl: url });
}

/** True when the module at `importMetaUrl` is the file node was started with (`node dist/…/cli.js`). */
export function isRunDirectly(importMetaUrl: string): boolean {
  return !!process.argv[1] && fileURLToPath(importMetaUrl) === realpathSync(process.argv[1]);
}

type OwnerRefusal = Extract<OwnerUrl, { ok: false }>;

/** A pino command's refusal: `fields`, never `{ err }` — a malformed URL's TypeError carries the raw string in an enumerable `input`. */
export function logOwnerRefusal(log: Pick<Logger, "error">, owner: OwnerRefusal): void {
  if (owner.fields) log.error(owner.fields, owner.error);
  else log.error(owner.error);
}

/** A plain-text command's refusal line (without its newline): the error, then its redacted detail when there is one. */
export function ownerRefusalLine(owner: OwnerRefusal): string {
  return owner.detail === undefined ? owner.error : `${owner.error}: ${owner.detail}`;
}

/**
 * `--user <id>` or `--user=<id>` at `argv[i]`: the id and the index the loop continues from, or the refusal. `seen`
 * says a `--user` came earlier; that refusal comes before the value is looked at, as both loops did.
 */
export function parseUserFlag(
  argv: readonly string[],
  i: number,
  seen: boolean,
): { ok: true; userId: string; next: number } | { ok: false; error: string } {
  const arg = argv[i]!;
  let value: string | undefined;
  let next = i;
  if (arg === "--user") {
    next = i + 1;
    value = argv[next];
  } else {
    value = arg.slice("--user=".length);
  }
  if (seen) return { ok: false, error: "--user given more than once" };
  if (value === undefined || !isUserId(value)) return { ok: false, error: "--user needs a user id (uuid)" };
  return { ok: true, userId: value, next };
}

/**
 * Runs `fn` on a client: the injected one (`deps.makePrisma`, tests) or one made with `make`. Only a client made here is
 * disconnected, after `fn` settles either way. An error from `fn` is rethrown as it was, even when the disconnect then
 * fails too (that failure is dropped, so the command reports the real cause); a disconnect failure after a success
 * is thrown.
 */
export async function withOwnedClient<C extends { $disconnect(): Promise<void> }, R>(
  make: (url: string) => C,
  url: string,
  deps: { makePrisma?: (url: string) => C },
  fn: (client: C) => Promise<R>,
): Promise<R> {
  const owned = deps.makePrisma === undefined;
  const client = deps.makePrisma ? deps.makePrisma(url) : make(url);
  let result: R;
  try {
    result = await fn(client);
  } catch (err) {
    if (owned) await client.$disconnect().catch(() => {});
    throw err;
  }
  if (owned) await client.$disconnect();
  return result;
}
