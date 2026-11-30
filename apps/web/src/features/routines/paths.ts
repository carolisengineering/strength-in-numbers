export const WORKOUTS_PATH = "/app/workouts";
export const NEW_ROUTINE_PATH = "/app/workouts/routines/new";
export const routinePath = (id: string): string => `/app/workouts/routines/${encodeURIComponent(id)}`;
/**
 * Router state on every link into the editor from a screen one Back away (the preview, the Start
 * screen): leaving the editor then goes Back instead of pushing, so history never holds the editor or a
 * duplicate preview behind the screen the lifter returns to.
 */
export const EDITOR_FROM_BACK = { back: true } as const;

export const cameFromBack = (state: unknown): boolean =>
  typeof state === "object" && state !== null && (state as Record<string, unknown>)["back"] === true;

export const routineEditPath = (id: string): string => `${routinePath(id)}/edit`;

/** Spec 10.10: a new routine pre-filled from this one. The id is in the path, so a reload rebuilds the copy. */
export const routineDuplicatePath = (id: string): string => `${routinePath(id)}/duplicate`;

/** Spec 10.9: the editor pre-filled from a finished workout. The id is in the path, so a reload rebuilds the draft. */
export const routineFromWorkoutPath = (workoutId: string): string => `/app/workouts/routines/from-workout/${encodeURIComponent(workoutId)}`;

/** Spec 10.4 AC20: the import screens (paste, check names, editor), under one layout route that holds the session. */
export const IMPORT_PATH = "/app/workouts/routines/import";
export const IMPORT_NAMES_PATH = `${IMPORT_PATH}/names`;
export const IMPORT_EDIT_PATH = `${IMPORT_PATH}/edit`;
