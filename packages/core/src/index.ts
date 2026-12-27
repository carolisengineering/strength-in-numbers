/**
 * @sin/core — framework-agnostic domain package.
 *
 * Hard rule (DESIGN.md §3.4, §7): no React, no DOM, no Node-only APIs in this
 * package. Enforced by scripts/purity-check.mjs, run in CI and the test suite.
 *
 * Spec 02 ships the foundation: shared enums, branded ids, unit conversion, and
 * the `/v1/me` DTO as the pattern later DTOs copy. Domain math (e1RM, volume, PR
 * rules) arrives with the feature specs that use it (05, 07); the OpenAPI→types
 * codegen seam arrives with Spec 03.
 */

export * from "./enums.js";
export * from "./ids.js";
export * from "./units.js";
export * from "./dto/me.js";
export * from "./dto/exercise.js";
export * from "./dto/exercise-reads.js";
export * from "./dto/workout.js";
export * from "./dto/set-entry.js";
export * from "./dto/personal-record.js";
export * from "./dto/progress.js";
export * from "./dto/routine.js";
export * from "./dto/routine-section.js";
export * from "./dto/workout-section.js";
export * from "./dto/section-timer.js";
export * from "./dto/account.js";
export * from "./dto/planned-set.js";
export * from "./time.js";
export * from "./workout-retime.js";
export * from "./records.js";
export * from "./modality-change.js";
export * from "./routines.js";
export * from "./plannedSets.js";
export * from "./supersets.js";
export * from "./sections.js";
export * from "./timer.js";
export * from "./workoutText.js";
export * from "./exerciseMatch.js";
export * from "./importPlan.js";
export * from "./workoutRoutine.js";
export * from "./hevy/index.js";
export * from "./telemetry.js";
