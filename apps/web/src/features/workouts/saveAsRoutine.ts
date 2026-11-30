/**
 * Spec 10.9 AC1: the summary's link into the routine editor. `workouts/` imports only four leaf modules from
 * `routines/` (Spec 10.1 AC28's scan), so the path and the "one Back away" router state are written here; a test
 * holds them equal to `routines/paths.ts` (`routineFromWorkoutPath`, `cameFromBack`).
 */
export const SAVE_AS_ROUTINE = "Save as routine";

export const saveAsRoutinePath = (workoutId: string): string => `/app/workouts/routines/from-workout/${encodeURIComponent(workoutId)}`;

/** The editor leaves by going Back when it sees this, so Cancel returns to the summary. */
export const SAVE_AS_ROUTINE_STATE = { back: true } as const;
