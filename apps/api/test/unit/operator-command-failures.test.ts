import { describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import type { Logger } from "pino";
import { rebuildRecords } from "../../src/records/rebuild.js";
import { runPurge } from "../../src/account/purge.js";
import { main as purgeMain } from "../../src/account/purge-cli.js";
import { capturingLogger } from "../helpers/capturing-logger.js";
import { ScriptedPrisma } from "../helpers/scripted-prisma.js";

const U1 = "018fcb3e-3b8a-7d6e-9c1a-000000000001";
const U2 = "018fcb3e-3b8a-7d6e-9c1a-000000000002";
const U3 = "018fcb3e-3b8a-7d6e-9c1a-000000000003";
const ROW_TEXT = "row text leak-probe@example.com";

/** Mimics a raw-query `P2010` without importing the generated client. */
class PrismaClientKnownRequestError extends Error {
  code = "P2010";
  clientVersion = "6.19.3";
  meta: { code: string; message: string };
  constructor(sqlstate: string) {
    super(`Raw query failed. Code: \`${sqlstate}\`. Message: \`${ROW_TEXT}\``);
    this.name = "PrismaClientKnownRequestError";
    this.meta = { code: sqlstate, message: ROW_TEXT };
  }
}

/** A scripted client whose `n`th transaction runs its body and then fails at commit. */
class CommitFailingPrisma extends ScriptedPrisma {
  transactions = 0;
  constructor(private readonly failAt?: { n: number; err: unknown }) {
    super();
  }
  override $transaction = async <T>(fn: (tx: this) => Promise<T>): Promise<T> => {
    this.transactions += 1;
    const out = await fn(this);
    if (this.failAt !== undefined && this.transactions === this.failAt.n) throw this.failAt.err;
    return out;
  };
}

function logger() {
  const { logger: log, lines, raw } = capturingLogger();
  return { log: log as unknown as Logger, lines, raw };
}

/** Each user's rebuild reads its roots once; with none, the recompute writes nothing. */
function scriptUsers(db: ScriptedPrisma, users: string[], rebuilt: number): void {
  db.queueRows(users.map((user_id) => ({ user_id })));
  for (let i = 0; i < rebuilt; i += 1) db.queueRows([]);
}

describe("refactor 2 PR 1 §3.5 — a rebuild says who failed", () => {
  it("all succeed: one records_rebuilt line per user", async () => {
    const db = new CommitFailingPrisma();
    scriptUsers(db, [U1, U2, U3], 3);
    const { log, lines } = logger();
    await expect(rebuildRecords(db as unknown as PrismaClient, log, {})).resolves.toEqual({ users: 3, records: 0 });
    expect(lines.filter((l) => l.msg === "records_rebuilt").map((l) => l.user_id)).toEqual([U1, U2, U3]);
  });

  it("a commit failure for the second user: no false success line, one records_rebuild_failed with the codes, the run stops", async () => {
    const err = new PrismaClientKnownRequestError("40001");
    const db = new CommitFailingPrisma({ n: 2, err });
    scriptUsers(db, [U1, U2, U3], 2);
    const { log, lines, raw } = logger();

    await expect(rebuildRecords(db as unknown as PrismaClient, log, {})).rejects.toBe(err);

    expect(lines.filter((l) => l.msg === "records_rebuilt").map((l) => l.user_id)).toEqual([U1]);
    const failed = lines.filter((l) => l.msg === "records_rebuild_failed");
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({
      level: 50,
      user_id: U2,
      error_class: "PrismaClientKnownRequestError",
      code: "P2010",
      sqlstate: "40001",
    });
    expect(raw.join("")).not.toContain("leak-probe@example.com");
    expect(db.transactions).toBe(2); // user three never started
  });

  it("a user id that matches nobody logs records_rebuild_no_such_user", async () => {
    const db = new CommitFailingPrisma();
    scriptUsers(db, [], 0);
    const { log, lines } = logger();
    await rebuildRecords(db as unknown as PrismaClient, log, { userId: U1 });
    expect(lines.filter((l) => l.msg === "records_rebuild_no_such_user")).toEqual([
      expect.objectContaining({ user_id: U1 }),
    ]);
  });
});

describe("refactor 2 PR 1 §3.5 — a purge failure names the user and the error codes, never the message", () => {
  it("account_purge_failed carries user_id, error_class, code and sqlstate", async () => {
    const db = new ScriptedPrisma();
    db.queueRows([{ id: U1, deleted_at: new Date("2026-01-01T00:00:00Z"), workouts: 1, sets: 2 }]);
    db.queueError(new PrismaClientKnownRequestError("23503")); // the counts read inside the purge
    const { log, lines } = logger();

    const summary = await runPurge(db as unknown as PrismaClient, log, { confirm: true, skipGrace: false });

    expect(summary.failed).toBe(1);
    const failed = lines.filter((l) => l.msg === "account_purge_failed");
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({ user_id: U1, error_class: "PrismaClientKnownRequestError", code: "P2010", sqlstate: "23503" });
    expect(JSON.stringify(failed[0])).not.toContain("leak-probe@example.com");
  });

  it("account_purge_skipped carries the reason", async () => {
    const db = new ScriptedPrisma();
    db.queueRows([]); // nothing eligible
    db.queueRows([]); // the target doesn't exist
    const { log, lines } = logger();
    await runPurge(db as unknown as PrismaClient, log, { confirm: true, skipGrace: false, userId: U1 });
    expect(lines.filter((l) => l.msg === "account_purge_skipped")).toEqual([
      expect.objectContaining({ user_id: U1, reason: "not-found" }),
    ]);
  });

  it("the purge command's own failure line carries the class and the codes", async () => {
    const out: string[] = [];
    const write = vi.spyOn(process.stdout, "write").mockImplementation((s) => {
      out.push(String(s));
      return true;
    });
    const failing = {
      $queryRaw: async () => {
        throw new PrismaClientKnownRequestError("57P01");
      },
      $disconnect: async () => {},
    };
    const env = { LOG_LEVEL: "info", OWNER_DATABASE_URL: "postgresql://u:p@localhost:5432/sin" };
    try {
      await expect(purgeMain([], env, { makePrisma: () => failing as never })).resolves.toBe(1);
    } finally {
      write.mockRestore();
    }
    const line = out.map((s) => JSON.parse(s) as Record<string, unknown>).find((l) => l.msg === "account purge failed");
    expect(line).toMatchObject({ error_class: "PrismaClientKnownRequestError", code: "P2010", sqlstate: "57P01" });
    expect(out.join("")).not.toContain("leak-probe@example.com");
  });
});
