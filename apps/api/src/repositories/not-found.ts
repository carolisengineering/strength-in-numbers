import { NotFoundError } from "../errors/app-error.js";

/**
 * The `404` for a workout, workout exercise, set, routine, workout section or exercise the acting user can't see: another user's and a missing one answer alike
 * (Spec 01 §6.3, Spec 21.0). One text each, built where a statement found no row. Not in `ownership.ts`, which holds
 * only the SQL ownership predicates (Spec 21.1 AC7 pins its exports).
 */
const WORKOUT_MISSING = "workout not found or not owned by the acting user";
/** Exported for `lockedWorkoutSpan`, which takes the text rather than a builder. */
export const WORKOUT_EXERCISE_MISSING = "workout exercise not found or not owned by the acting user";

export const workoutMissing = (): NotFoundError => new NotFoundError(WORKOUT_MISSING);
export const workoutExerciseMissing = (): NotFoundError => new NotFoundError(WORKOUT_EXERCISE_MISSING);

/** Exported for `lockedWorkoutSpan`, which takes the text rather than a builder. */
export const SET_MISSING = "set not found or not owned by the acting user";
const ROUTINE_MISSING = "routine not found or not owned by the acting user";
const WORKOUT_SECTION_MISSING = "workout section not found or not owned by the acting user";
const EXERCISE_MISSING = "exercise not found or not visible to the acting user";

export const setMissing = (): NotFoundError => new NotFoundError(SET_MISSING);
export const routineMissing = (): NotFoundError => new NotFoundError(ROUTINE_MISSING);
export const workoutSectionMissing = (): NotFoundError => new NotFoundError(WORKOUT_SECTION_MISSING);
export const exerciseMissing = (): NotFoundError => new NotFoundError(EXERCISE_MISSING);
