import { describe, expect, it } from "vitest";
import {
  WORKOUT_COLUMNS,
  WORKOUT_COLUMNS_W,
  WORKOUT_DB_COLUMNS,
  WORKOUT_EXERCISE_COLUMNS,
  WORKOUT_EXERCISE_DB_COLUMNS,
} from "../../src/repositories/workout-columns.js";

// Refactor PR 16a: the lists as the statements wrote them out before the constants (same order, so the audit reads the same).
const WORKOUT_ORDER =
  "id, user_id, title, notes, started_at, ended_at, local_date, tz_offset_minutes, client_generated_id, source, created_at, updated_at, routine_name_snapshot, planned_duration_s";
const WORKOUT_EXERCISE_ORDER =
  "id, workout_id, position, exercise_id, exercise_name_snapshot, modality_snapshot, notes, created_at, updated_at, target_sets, target_reps_low, target_reps_high, target_rpe, rest_seconds, superset_group, section_id";

describe("Refactor 16a — the workout column lists written once", () => {
  it("WORKOUT_COLUMNS is the typed array, joined, in the order the statements used", () => {
    expect(WORKOUT_COLUMNS.sql).toBe(WORKOUT_DB_COLUMNS.join(", "));
    expect(WORKOUT_COLUMNS.sql).toBe(WORKOUT_ORDER);
  });

  it("WORKOUT_COLUMNS_W is the same list with the w. prefix", () => {
    expect(WORKOUT_COLUMNS_W.sql).toBe(WORKOUT_DB_COLUMNS.map((c) => `w.${c}`).join(", "));
  });

  it("WORKOUT_EXERCISE_COLUMNS is its typed array, joined, in the order the statements used", () => {
    expect(WORKOUT_EXERCISE_COLUMNS.sql).toBe(WORKOUT_EXERCISE_DB_COLUMNS.join(", "));
    expect(WORKOUT_EXERCISE_COLUMNS.sql).toBe(WORKOUT_EXERCISE_ORDER);
  });

  it("none of the three binds a value", () => {
    for (const fragment of [WORKOUT_COLUMNS, WORKOUT_COLUMNS_W, WORKOUT_EXERCISE_COLUMNS]) {
      expect(fragment.values).toEqual([]);
    }
  });
});
