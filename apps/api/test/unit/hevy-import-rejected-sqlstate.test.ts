import { describe, expect, it } from "vitest";
import type { PrismaClient } from "@prisma/client";
import type { ImportedWorkout } from "@sin/core";
import { createHevyImportRepository } from "../../src/repositories/hevy-import.prisma.js";
import { ScriptedPrisma } from "../helpers/scripted-prisma.js";

const U = "0192a1b2-0000-7000-8000-0000000000aa";
const EXERCISE = "0192f0c0-0000-7000-8000-000000000001";

const workout = (over: Partial<ImportedWorkout> = {}): ImportedWorkout => ({
  title: "Push",
  notes: null,
  startedAt: "2026-09-10T10:00:00.000Z",
  endedAt: "2026-09-10T11:00:00.000Z",
  localDate: "2026-09-10",
  tzOffsetMinutes: 0,
  sections: [],
  exercises: [
    {
      exerciseId: EXERCISE,
      nameSnapshot: "Bench Press",
      modalitySnapshot: "weight_reps",
      notes: null,
      supersetGroup: null,
      sectionIndex: null,
      sets: [
        {
          setType: "working",
          reps: 5,
          weight: 60,
          weightUnit: "kg",
          distance: null,
          distanceUnit: null,
          durationS: null,
          calories: null,
          rpe: null,
          isComplete: true,
          setNumber: 1,
        },
      ],
    },
  ],
  rootIds: [EXERCISE],
  ...over,
});

/** Mimics a raw-query `P2010` without importing the generated client. */
class PrismaClientKnownRequestError extends Error {
  code = "P2010";
  clientVersion = "6.19.3";
  meta: { code: string; message: string };
  constructor(sqlstate: string) {
    super(`Raw query failed. Code: \`${sqlstate}\`. Message: \`row text\``);
    this.name = "PrismaClientKnownRequestError";
    this.meta = { code: sqlstate, message: "row text" };
  }
}

describe("refactor 2 PR 1 §3.6 — a database-rejected import row is counted by its code", () => {
  it.each(["23514", "23503", "22003"])("a %s from the write answers rejected with that sqlstate", async (sqlstate) => {
    const db = new ScriptedPrisma();
    db.queueError(new PrismaClientKnownRequestError(sqlstate)); // the usable-exercise read, first in the transaction
    const repo = createHevyImportRepository(db as unknown as PrismaClient);
    await expect(repo.writeImportedWorkout(U, "H-1", workout())).resolves.toStrictEqual({ kind: "rejected", sqlstate });
  });

  it("a row the pure re-check rejects carries no sqlstate", async () => {
    const repo = createHevyImportRepository(new ScriptedPrisma() as unknown as PrismaClient);
    const out = await repo.writeImportedWorkout(U, "H-1", workout({ endedAt: "2026-09-10T09:00:00.000Z" }));
    expect(out).toStrictEqual({ kind: "rejected" });
  });

  it("a database error that isn't a rejection is still thrown", async () => {
    const db = new ScriptedPrisma();
    const err = new PrismaClientKnownRequestError("40P01");
    db.queueError(err);
    const repo = createHevyImportRepository(db as unknown as PrismaClient);
    await expect(repo.writeImportedWorkout(U, "H-1", workout())).rejects.toBe(err);
  });
});
