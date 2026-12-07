/**
 * Spec 10.9 — the copy that is new with "Save as routine". Fixed text; the notice names only exercises already on
 * the lifter's screen (the workout's own). Every other line is Spec 10.4's (`importNoticeText`) or the editor's. The menu item's
 * label is in `workouts/saveAsRoutine.ts`, beside the button.
 */

/** Above the pre-filled editor: the counterpart of the import's "Read from your text…". */
export const FROM_WORKOUT_NOTICE = "Copied from your workout. Check the sets and notes, then tap Save.";

/** Shown while the workout, the catalog and the routines list load. */
export const FROM_WORKOUT_LOADING = "Loading your workout…";

/** The workout itself could not be read: the summary's own words and action label. */
export const WORKOUT_LOAD_FAILED = "Couldn't load this workout.";
export const TRY_AGAIN = "Try again";

export const exercisesLeftOut =(names: readonly string[]): string => `Left out because they're no longer in your exercises: ${names.join(", ")}.`;

/** Minor 842 (#417): a section the workout drew in two pieces, joined in the routine; names only its sections. */
export const sectionJoined = (names: readonly string[]): string => `Exercises from a section done in two parts are together here: ${names.join(", ")}.`;

/** "Workout Oct 6", or "Workout Oct 6, 2025" for another year: the name of a workout with no title. */
export const fallbackRoutineName = (dateText: string): string => `Workout ${dateText}`;
