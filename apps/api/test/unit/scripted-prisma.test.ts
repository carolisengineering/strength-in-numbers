// apps/api/test/unit/scripted-prisma.test.ts
import { Prisma } from "@prisma/client";
import { describe, expect, it } from "vitest";
import { QueuedPrisma, ScriptedPrisma, workoutRepoOver } from "../helpers/scripted-prisma.js";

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
});
