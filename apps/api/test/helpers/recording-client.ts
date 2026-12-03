import { Prisma, type PrismaClient } from "@prisma/client";

type Raw = (first: unknown, ...values: unknown[]) => unknown;

/**
 * A raw call's SQL text: a tagged template's strings and values joined (nested `Prisma.sql` fragments in full), or a
 * `Prisma.Sql` object's own text.
 */
function sqlText(first: unknown, values: unknown[]): string {
  if (Array.isArray(first)) return Prisma.sql(first as unknown as TemplateStringsArray, ...values).sql;
  return String((first as { sql?: string }).sql ?? first);
}

/** `$queryRaw` / `$executeRaw` on `target`, recording each call's SQL text into `seen` on its way through. */
function recordingRaw(target: object, value: unknown, seen: string[]): Raw {
  return (first, ...values) => {
    seen.push(sqlText(first, values));
    return (value as Raw).call(target, first, ...values);
  };
}

/**
 * The real client, with every `$queryRaw` and `$executeRaw` run inside `$transaction` recorded (its SQL text, in
 * order) on its way through. Everything else passes through unchanged. For tests that pin a statement's shape or
 * order against a real database (minors 207, 286). Only the interactive `$transaction(fn)` form is wrapped, and the
 * `Unsafe` raw calls are not recorded: a test of code that uses either needs this helper extended first.
 *
 * With `{ root: true }`, the raw calls made on the client itself, outside a transaction, are recorded too.
 */
export function recordingClient(prisma: PrismaClient, opts: { root?: boolean } = {}): { client: PrismaClient; seen: string[] } {
  const seen: string[] = [];
  const recordingTx = (tx: object) =>
    new Proxy(tx, {
      get(target, key) {
        const value = Reflect.get(target, key) as unknown;
        if (key === "$queryRaw" || key === "$executeRaw") return recordingRaw(target, value, seen);
        return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
      },
    });
  const client = new Proxy(prisma, {
    get(target, key) {
      if (key === "$transaction") {
        return (fn: (tx: object) => Promise<unknown>, txOpts?: unknown) => target.$transaction((tx) => fn(recordingTx(tx)), txOpts as never);
      }
      const value = Reflect.get(target, key) as unknown;
      if (opts.root === true && (key === "$queryRaw" || key === "$executeRaw")) return recordingRaw(target, value, seen);
      return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  }) as PrismaClient;
  return { client, seen };
}
