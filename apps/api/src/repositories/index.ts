import type { UserScopedDb } from "../db/scoped.js";
import type { AccountExportRepository } from "./account-export.js";
import { createAccountExportRepository } from "./account-export.prisma.js";
import type { ExerciseRepository } from "./exercise.js";
import { createExerciseRepository } from "./exercise.prisma.js";
import type { HevyImportRepository } from "./hevy-import.js";
import { createHevyImportRepository } from "./hevy-import.prisma.js";
import type { HevyRepository } from "./hevy.js";
import { createHevyRepository } from "./hevy.prisma.js";
import type { PersonalRecordRepository } from "./personal-record.js";
import { createPersonalRecordRepository } from "./personal-record.prisma.js";
import type { RoutineRepository } from "./routine.js";
import { createRoutineRepository } from "./routine.prisma.js";
import type { UserRepository } from "./user.js";
import { createUserRepository } from "./user.prisma.js";
import type { WorkoutRepository } from "./workout.js";
import { createWorkoutRepository } from "./workout.prisma.js";

/** Every repository the app's routes use: `BuildAppDeps` and `V1RouteDeps` extend this. */
export interface Repositories {
  userRepository: UserRepository;
  exerciseRepository: ExerciseRepository;
  workoutRepository: WorkoutRepository;
  personalRecordRepository: PersonalRecordRepository;
  /** Spec 09. */
  routineRepository: RoutineRepository;
  /** Spec 11. */
  accountExportRepository: AccountExportRepository;
  /** Spec 19.0. */
  hevyRepository: HevyRepository;
  /** Spec 19.1. */
  hevyImportRepository: HevyImportRepository;
}

/**
 * Spec 21.1 AC20: every repository built from the one scoped handle `createScopedDb` returned, never the bare client.
 * The workout repository shares the bag's exercise repository.
 */
export function createRepositories(db: UserScopedDb): Repositories {
  const exerciseRepository = createExerciseRepository(db);
  return {
    userRepository: createUserRepository(db),
    exerciseRepository,
    workoutRepository: createWorkoutRepository(db, exerciseRepository),
    personalRecordRepository: createPersonalRecordRepository(db),
    routineRepository: createRoutineRepository(db),
    accountExportRepository: createAccountExportRepository(db),
    hevyRepository: createHevyRepository(db),
    hevyImportRepository: createHevyImportRepository(db),
  };
}
