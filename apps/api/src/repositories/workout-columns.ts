import { Prisma } from "@prisma/client";
import { isoDate } from "../util.js";
import type { PlannedSetDbRow } from "./planned-sets.js";
import { timedFieldsFromColumns, type TimedColumns } from "./section-timer-columns.js";
import type { WorkoutRecord, WorkoutSectionRecord } from "./workout.js";

/**
 * Refactor PR 16a: the `workout` and `workout_exercise` column lists, written once. The workout
 * statements, the account export and history use these constants; add a new column here. They are
 * plain `Prisma.sql` literals (not `Prisma.raw` builders), so the query audit shows their text.
 */

export interface WorkoutDbRow {
  id: string;
  user_id: string;
  title: string | null;
  notes: string | null;
  started_at: Date;
  ended_at: Date | null;
  local_date: Date;
  tz_offset_minutes: number;
  client_generated_id: string;
  source: string;
  created_at: Date;
  updated_at: Date;
  routine_name_snapshot: string | null;
  /** Spec 07.4 §4 (migration 0012): NULL unless a live workout has a planned "took". */
  planned_duration_s: number | null;
}

export function toRecord(r: WorkoutDbRow): WorkoutRecord {
  return {
    id: r.id,
    userId: r.user_id,
    title: r.title,
    notes: r.notes,
    startedAt: r.started_at,
    endedAt: r.ended_at,
    localDate: isoDate(r.local_date),
    tzOffsetMinutes: r.tz_offset_minutes,
    clientGeneratedId: r.client_generated_id,
    source: r.source,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    routineName: r.routine_name_snapshot,
    plannedDurationS: r.planned_duration_s ?? null,
  };
}

export interface WorkoutExerciseDbRow {
  id: string;
  workout_id: string;
  position: number;
  exercise_id: string;
  exercise_name_snapshot: string;
  modality_snapshot: string;
  notes: string | null;
  created_at: Date;
  updated_at: Date;
  target_sets: number | null;
  target_reps_low: number | null;
  target_reps_high: number | null;
  target_rpe: number | null;
  rest_seconds: number | null;
  superset_group: number | null;
  /** Spec 09.1 — `json_agg` of the exercise's planned rows, `[]` when none. */
  planned_sets: PlannedSetDbRow[];
  section_id: string | null;
}

/** Every `WorkoutDbRow` column, in the order the statements write them; the check below fails the build if one is missed. */
export const WORKOUT_DB_COLUMNS = [
  "id", "user_id", "title", "notes", "started_at", "ended_at", "local_date",
  "tz_offset_minutes", "client_generated_id", "source", "created_at", "updated_at", "routine_name_snapshot", "planned_duration_s",
] as const satisfies readonly (keyof WorkoutDbRow)[];
const everyWorkoutColumnListed: Exclude<keyof WorkoutDbRow, (typeof WORKOUT_DB_COLUMNS)[number]> extends never ? true : never = true;
void everyWorkoutColumnListed;

/** The 16 shared `workout_exercise` columns. `planned_sets` is computed (`json_agg`, or `'[]'::json` on an insert), so each statement still writes it after the list. */
export const WORKOUT_EXERCISE_DB_COLUMNS = [
  "id", "workout_id", "position", "exercise_id", "exercise_name_snapshot", "modality_snapshot", "notes",
  "created_at", "updated_at", "target_sets", "target_reps_low", "target_reps_high", "target_rpe",
  "rest_seconds", "superset_group", "section_id",
] as const satisfies readonly (keyof WorkoutExerciseDbRow)[];
const everyWorkoutExerciseColumnListed: Exclude<
  keyof WorkoutExerciseDbRow,
  (typeof WORKOUT_EXERCISE_DB_COLUMNS)[number] | "planned_sets"
> extends never
  ? true
  : never = true;
void everyWorkoutExerciseColumnListed;

// The literals below repeat the arrays above; test/unit/workout-columns.test.ts checks they match.
export const WORKOUT_COLUMNS = Prisma.sql`id, user_id, title, notes, started_at, ended_at, local_date, tz_offset_minutes, client_generated_id, source, created_at, updated_at, routine_name_snapshot, planned_duration_s`;

export const WORKOUT_COLUMNS_W = Prisma.sql`w.id, w.user_id, w.title, w.notes, w.started_at, w.ended_at, w.local_date, w.tz_offset_minutes, w.client_generated_id, w.source, w.created_at, w.updated_at, w.routine_name_snapshot, w.planned_duration_s`;

export const WORKOUT_EXERCISE_COLUMNS = Prisma.sql`id, workout_id, position, exercise_id, exercise_name_snapshot, modality_snapshot, notes, created_at, updated_at, target_sets, target_reps_low, target_reps_high, target_rpe, rest_seconds, superset_group, section_id`;

/** Spec 09.5 — `TimedColumns` carries the timer, result and `round_times` (`roundTimesJson`, ordered by round). */
export interface WorkoutSectionDbRow extends TimedColumns {
  id: string;
  position: number;
  name: string;
  notes: string | null;
  added_in_workout: boolean;
}

export function toWorkoutSectionRecord(r: WorkoutSectionDbRow): WorkoutSectionRecord {
  return {
    id: r.id,
    position: r.position,
    name: r.name,
    notes: r.notes,
    addedInWorkout: r.added_in_workout,
    ...timedFieldsFromColumns(r),
  };
}
