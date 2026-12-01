import type { PrismaClient } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import { createScopedDb } from "../../src/db/scoped.js";
import { createWorkoutRepository } from "../../src/repositories/workout.prisma.js";
import type * as WorkoutPrisma from "../../src/repositories/workout.prisma.js";
import { createRepositories } from "../../src/repositories/index.js";

// Records the exercise repository each workout repository is built with, as server.ts wires it.
vi.mock("../../src/repositories/workout.prisma.js", async (importOriginal) => {
  const actual = await importOriginal<typeof WorkoutPrisma>();
  return { ...actual, createWorkoutRepository: vi.fn(actual.createWorkoutRepository) };
});

/** Refactor PR 1 — one repository bag: the eight repositories every caller builds, from one scoped handle. */
describe("createRepositories — the one repository bag", () => {
  // No query runs: building a repository only closes over the handle.
  const db = createScopedDb({} as unknown as PrismaClient);

  it("builds exactly the eight repositories, each an object", () => {
    const bag = createRepositories(db);
    expect(Object.keys(bag).sort()).toEqual([
      "accountExportRepository",
      "exerciseRepository",
      "hevyImportRepository",
      "hevyRepository",
      "personalRecordRepository",
      "routineRepository",
      "userRepository",
      "workoutRepository",
    ]);
    for (const value of Object.values(bag)) expect(typeof value).toBe("object");
  });

  it("builds the workout repository on the scoped handle with the bag's own exercise repository", () => {
    vi.mocked(createWorkoutRepository).mockClear();
    const bag = createRepositories(db);
    expect(vi.mocked(createWorkoutRepository)).toHaveBeenCalledTimes(1);
    const [handle, exerciseRepository] = vi.mocked(createWorkoutRepository).mock.calls[0]!;
    expect(handle).toBe(db);
    expect(exerciseRepository).toBe(bag.exerciseRepository);
  });
});
