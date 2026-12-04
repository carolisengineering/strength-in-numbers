/**
 * Spec 10.4 §6.1 — pure reader for pasted Live Text (a gym app's workout screenshots). Cleaning
 * chunks the paste at status-bar clock lines, drops exact furniture lines and removes the overlap
 * between consecutive screenshots. Every function is total and linear: anchored patterns, no
 * nested quantifiers. No I/O, no DOM, no Node APIs.
 *
 * The code lives in `./workoutText/` (refactor PR 13a): `patterns.ts`, `clean.ts`, `timerLines.ts` and
 * `read.ts`, each importing only the files before it. This file re-exports the public names, so
 * `badgeText` and the other helpers the files share stay out of `@sin/core`.
 */
export { collapseLine, HEADING_WORDS } from "./workoutText/patterns.js";
export { IMPORT_TEXT_MAX, CLOCK_LINE, RESULTS_LINE, BADGE_LINES, GYM_LINES, NAV_LINES, NETWORK_NAMES, isIconLine, isStatusBarLine, isBadgeLine, isFurnitureLine, ocrKey, cleanWorkoutText } from "./workoutText/clean.js";
export type { CleanResult } from "./workoutText/clean.js";
export { scoreKindOf, sectionTimerOf } from "./workoutText/timerLines.js";
export type { ScoreKind } from "./workoutText/timerLines.js";
export { readWorkoutText } from "./workoutText/read.js";
export type { ReadSection, ReadRow, ReadItem, ReadName, LinePlacement, ReadResult } from "./workoutText/read.js";
