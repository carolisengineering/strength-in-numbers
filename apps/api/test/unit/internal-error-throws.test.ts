import { describe, expect, it } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { InternalError } from "../../src/errors/app-error.js";
import { createUserRepository } from "../../src/repositories/user.prisma.js";
import { createAccountExportRepository } from "../../src/repositories/account-export.prisma.js";
import { parseSyncToken } from "../../src/repositories/sync-token.js";
import { ScriptedPrisma } from "../helpers/scripted-prisma.js";

const U = "0192a1b2-0000-7000-8000-0000000000aa";

/** Refactor 2 PR 1 §3.7: a bare `Error` on a request path becomes the `InternalError` that exists for it (still a 500). */
describe("refactor 2 PR 1 §3.7 — bare throws on request paths are InternalError", () => {
  it("an update that finds no user row", async () => {
    const db = new ScriptedPrisma();
    db.queueRows([]);
    const err = await createUserRepository(db as unknown as PrismaClient).updateProfile(U, { displayName: "x" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(InternalError);
    expect((err as Error).message).toBe("updateProfile: user row not found");
  });

  it("a provision whose re-read finds no row", async () => {
    const db = new ScriptedPrisma();
    db.queueRows([]); // the re-read after the upsert
    const err = await createUserRepository(db as unknown as PrismaClient)
      .provision({ authSub: "auth0|x", email: "a@b.com", emailVerified: true })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(InternalError);
    expect((err as Error).message).toBe("provision: user row missing after upsert + re-read");
  });

  it("an export whose user row is gone", async () => {
    const db = new ScriptedPrisma();
    db.queueRows([{ exported_at: new Date(), pairs: [], rules: [], links: [] }]);
    db.queueRows([]); // the user row
    const err = await createAccountExportRepository(db as unknown as PrismaClient).snapshot(U).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(InternalError);
    expect((err as Error).message).toBe("account export: the user row is gone");
  });

  it("a sync token without the version prefix", () => {
    let err: unknown;
    try {
      parseSyncToken("nope");
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(InternalError);
    expect((err as Error).message).toBe("parseSyncToken: not a version-1 sync token (validate with isSyncToken first)");
  });
});
