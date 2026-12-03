// apps/api/test/unit/recording-client.test.ts
import { Prisma, type PrismaClient } from "@prisma/client";
import { describe, expect, it } from "vitest";
import { recordingClient } from "../helpers/recording-client.js";

/** A stand-in client: both raw calls resolve to [] and `$transaction(fn)` runs `fn` on a transaction object of the same kind. */
function fakeClient(): PrismaClient {
  const raw = {
    $queryRaw: () => Promise.resolve([]),
    $executeRaw: () => Promise.resolve(0),
  };
  return {
    ...raw,
    $transaction: (fn: (tx: typeof raw) => Promise<unknown>) => fn({ ...raw }),
  } as unknown as PrismaClient;
}

describe("refactor 10b — recordingClient's root option", () => {
  it("without it, a call on the root client is not recorded, and one inside a transaction is (as before)", async () => {
    const { client, seen } = recordingClient(fakeClient());
    await client.$queryRaw`SELECT 1`;
    await client.$transaction(async (tx) => {
      await tx.$executeRaw`UPDATE "t" SET x = ${1}`;
    });
    expect(seen).toEqual(['UPDATE "t" SET x = ?']);
  });

  it("with it, calls on the root client are recorded too, in order", async () => {
    const { client, seen } = recordingClient(fakeClient(), { root: true });
    await client.$queryRaw`SELECT ${1}`;
    await client.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 2`;
    });
    await client.$executeRaw`DELETE FROM "t"`;
    expect(seen).toEqual(["SELECT ?", "SELECT 2", 'DELETE FROM "t"']);
  });

  it("a nested Prisma.sql fragment shows in full", async () => {
    const { client, seen } = recordingClient(fakeClient(), { root: true });
    const fragment = Prisma.sql`EXISTS (SELECT 1 FROM "set_entry" WHERE id = ${"a"})`;
    await client.$queryRaw`SELECT ${fragment} AS locked`;
    expect(seen).toEqual(['SELECT EXISTS (SELECT 1 FROM "set_entry" WHERE id = ?) AS locked']);
  });

  it("a Prisma.Sql object as the first argument is recorded by its text", async () => {
    const { client, seen } = recordingClient(fakeClient(), { root: true });
    await client.$queryRaw(Prisma.sql`SELECT ${1} + ${2}`);
    expect(seen).toEqual(["SELECT ? + ?"]);
  });
});
