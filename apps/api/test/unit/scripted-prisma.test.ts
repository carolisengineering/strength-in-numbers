// apps/api/test/unit/scripted-prisma.test.ts
import { Prisma } from "@prisma/client";
import { describe, expect, it } from "vitest";
import { uuidv7 } from "uuidv7";
import type { RawClient } from "../../src/db/scoped.js";
import { lockOneOffForFinish } from "../../src/repositories/routine-one-off.prisma.js";
import { QueuedPrisma, RoutineLockAwarePrisma, ScriptedPrisma, workoutRepoOver } from "../helpers/scripted-prisma.js";

/** The scripted Prisma stubs (`test/helpers/scripted-prisma.ts`) answer as the real client would. */
describe("minors 924, 925 — the stubs reject like the real client", () => {
  it("minor 924, minor 925: an empty queue rejects, naming the statement", async () => {
    const stub = new ScriptedPrisma();
    let p: Promise<unknown> | undefined;
    expect(() => {
      p = stub.$queryRaw`SELECT 1`;
    }).not.toThrow();
    await expect(p).rejects.toThrow("ScriptedPrisma: no queued response for: SELECT 1");
  });

  it("minor 924: a queued error rejects instead of throwing", async () => {
    const stub = new ScriptedPrisma();
    const err = new Error("queued");
    stub.queueError(err);
    let p: Promise<unknown> | undefined;
    expect(() => {
      p = stub.$queryRaw`SELECT 1`;
    }).not.toThrow();
    await expect(p).rejects.toBe(err);
  });

  it("minor 924: QueuedPrisma's empty queue rejects too", async () => {
    const stub = new QueuedPrisma();
    let p: Promise<unknown> | undefined;
    expect(() => {
      p = stub.$queryRaw`SELECT 1`;
    }).not.toThrow();
    await expect(p).rejects.toThrow("ScriptedPrisma: no queued response for: SELECT 1");
  });
});

describe("minor 1025 — a nested fragment is recorded as Prisma would send it", () => {
  it("minor 1025: ScriptedPrisma flattens a nested Prisma.sql", async () => {
    const stub = new ScriptedPrisma();
    await stub.$executeRaw`UPDATE "x" SET ${Prisma.sql`a = ${1}`} WHERE id = ${2}`;
    expect(stub.calls).toEqual([{ sql: 'UPDATE "x" SET a = ? WHERE id = ?', values: [1, 2] }]);
  });

  it("minor 1025: QueuedPrisma flattens too", async () => {
    const stub = new QueuedPrisma().queue_(0);
    await stub.$executeRaw`UPDATE "x" SET ${Prisma.sql`a = ${1}`} WHERE id = ${2}`;
    expect(stub.calls).toEqual(['UPDATE "x" SET a = ? WHERE id = ?']);
    expect(stub.values).toEqual([[1, 2]]);
  });
});

describe("minor 929 — workoutRepoOver takes a stub", () => {
  it("minor 929: an object with no $queryRaw doesn't compile", () => {
    // @ts-expect-error minor 929: an object with no $queryRaw isn't a stub
    expect(() => workoutRepoOver({})).not.toThrow();
  });

  it("minor 1209: nor does one with no $executeRaw", () => {
    // @ts-expect-error minor 1209: a write would die with "not a function" instead of naming its statement
    expect(() => workoutRepoOver({ $queryRaw: () => Promise.resolve([]) })).not.toThrow();
  });
});

describe("minor 1210 — RoutineLockAwarePrisma answers only the routine lock", () => {
  it("minor 1210: a statement that only contains the lock's text takes its queued answer", async () => {
    const stub = new RoutineLockAwarePrisma();
    stub.queueRows([{ n: 1 }]);
    await expect(stub.$queryRaw`SELECT 1 FROM (${Prisma.sql`SELECT r.id FROM "routine" r WHERE TRUE FOR UPDATE`}) q`).resolves.toEqual([{ n: 1 }]);
  });

  it("minor 1210 (Review focus 5): the lock a finish sends is answered with nothing queued", async () => {
    const stub = new RoutineLockAwarePrisma();
    await expect(lockOneOffForFinish(stub as unknown as RawClient, uuidv7(), uuidv7())).resolves.toBeNull();
    expect(stub.calls).toHaveLength(1);
  });
});
