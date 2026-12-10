import { ROUTINE_SECTIONS_MAX } from "@sin/core";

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

/**
 * Spec 10.9 only (minor 1167): called when `emptyNames` is non-empty; otherwise Spec 10.4's line (`importNoticeText`).
 * The first part is left off when every section that left was empty.
 */
export const sectionsLeftOut = (names: readonly string[], emptyNames: readonly string[]): string =>
  [
    `Only the first ${ROUTINE_SECTIONS_MAX} sections were kept.`,
    ...(names.length > 0 ? [`Left out, with their exercises: ${names.join(", ")}.`] : []),
    `Left out, with no exercises: ${emptyNames.join(", ")}.`,
  ].join(" ");

/** "Workout Oct 6", or "Workout Oct 6, 2025" for another year: the name of a workout with no title. */
export const fallbackRoutineName = (dateText: string): string => `Workout ${dateText}`;
