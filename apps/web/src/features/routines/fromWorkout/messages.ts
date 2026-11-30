/**
 * Spec 10.9 — the copy that is new with "Save as routine". Fixed text; the notice names only exercises already on
 * the lifter's screen (the workout's own). Every other line is Spec 10.4's (`importNoticeText`) or the editor's.
 */

/** The item in a finished workout's Workout menu. */
export const SAVE_AS_ROUTINE = "Save as routine";

/** Above the pre-filled editor: the counterpart of the import's "Read from your text…". */
export const FROM_WORKOUT_NOTICE = "Copied from your workout. Check the sets and notes, then tap Save.";

/** Shown while the workout, the catalog and the routines list load. */
export const FROM_WORKOUT_LOADING = "Loading your workout…";

export const exercisesLeftOut = (names: readonly string[]): string => `Left out because they're no longer in your exercises: ${names.join(", ")}.`;

/** "Workout Oct 6", or "Workout Oct 6, 2025" for another year: the name of a workout with no title. */
export const fallbackRoutineName = (dateText: string): string => `Workout ${dateText}`;
