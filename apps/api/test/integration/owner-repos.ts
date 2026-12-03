import { createExerciseRepository } from "../../src/repositories/exercise.prisma.js";
import type { WorkoutRepository } from "../../src/repositories/workout.js";
import { createWorkoutRepository } from "../../src/repositories/workout.prisma.js";
import type { IntegrationDb } from "./helpers.js";

/*
 * Repositories on the owner client, for repository-level tests whose fixtures and assertions are on `db.prisma` too.
 * An HTTP-level test builds its app with `appRepositories(db.app)` instead. Not in the app helpers' files: the app-login
 * scan (`http-tests-on-app-login.test.ts`) forbids `Repository(db.prisma` beside the app builder.
 */

/** The workout repository on the owner client, over the exercise repository it needs. */
export function ownerWorkoutRepo(db: IntegrationDb): WorkoutRepository {
  return createWorkoutRepository(db.prisma, createExerciseRepository(db.prisma));
}
