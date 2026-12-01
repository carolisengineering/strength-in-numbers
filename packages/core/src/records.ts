/**
 * Personal-record math (Spec 07.0 §6.1, DESIGN §4.5). Pure; one implementation
 * shared by the API's finish / delete / rebuild paths and, later, the clients.
 *
 * Every value is an integer in thousandths ("milli"): kg × 1000 for the load
 * types, reps × kg × 1000 for set volume, reps × 1000 for max_reps, and
 * calories / meters / seconds × 1000 for the Spec 05.3 types — so one
 * `numeric(14,3)` column and one formatter serve all seven, and every
 * comparison is exact (D3). The largest value is SET_DURATION_S_MAX × 1000
 * ≈ 2.1e12, far inside Number.MAX_SAFE_INTEGER, so no BigInt is needed.
 */
import { RECORD_TYPE_VALUES, RECORD_UNIT_BY_TYPE, type Modality, type RecordType, type RecordUnit, type SetType } from "./enums.js";

/** One qualifying set (working, in a finished workout), caller-sorted by
 * (workout started_at, workout id, workout_exercise position, set_number). */
export interface RecordSet {
  setId: string;
  workoutId: string;
  /** The set's workout_exercise.modality_snapshot. */
  modality: string;
  weightKgMilli: number | null;
  reps: number | null;
  /** distance_m in milli-meters (Spec 05.3); absent = null. */
  distanceMMilli?: number | null;
  /** duration_s in whole seconds; absent = null. */
  durationS?: number | null;
  /** Whole calories; absent = null. */
  calories?: number | null;
}

export interface ComputedRecord {
  recordType: RecordType;
  valueMilli: number;
  unit: RecordUnit;
  setId: string;
  workoutId: string;
  /** Best value of this type over strictly-earlier workouts (D16). */
  previousValueMilli: number | null;
  /** Spec 07.5: the exact canonical weight a `max_reps_at_weight` row is about, milli-kg; null for every other type. */
  atWeightKgMilli: number | null;
}

/** Spec 07.5 D1: a most-reps-at-a-weight record needs at least this many reps (the holder, never the baseline, D6). */
export const REPS_AT_WEIGHT_MIN_REPS = 6;

const DECIMAL_3 = /^(\d+)(?:\.(\d{1,3}))?$/;

/** `"61.235"` → `61235`: a non-negative decimal with up to 3 places (Postgres `numeric(…,3)::text`) in milli-units. */
export function parseDecimalMilli(decimalString: string): number {
  const m = DECIMAL_3.exec(decimalString);
  if (!m) throw new Error(`not a non-negative decimal with ≤ 3 places: ${JSON.stringify(decimalString)}`);
  const milli = Number(m[1]) * 1000 + Number((m[2] ?? "").padEnd(3, "0"));
  if (!Number.isSafeInteger(milli)) throw new Error(`decimal out of range: ${decimalString}`);
  return milli;
}

/** The same parser under its weight name: kilograms in milli-kilograms. Meters use `parseDecimalMilli` (Spec 05.3 AC35). */
export const parseWeightKgMilli = parseDecimalMilli;

/** `61235` → `"61.235"` — string arithmetic, no division. */
export function milliToDecimalString(milli: number): string {
  if (!Number.isSafeInteger(milli) || milli < 0) {
    throw new Error(`milli must be a non-negative safe integer: ${milli}`);
  }
  const digits = String(milli).padStart(4, "0");
  return `${digits.slice(0, -3)}.${digits.slice(-3)}`;
}

/** Floor division of non-negative safe integers. The IEEE quotient of two
 * integers below 2^53 is correctly rounded, so flooring it is exact. */
function divFloor(a: number, b: number): number {
  return Math.floor(a / b);
}

/** Epley e1RM in milli-kg, rounded half-up: floor((w × (30 + reps) + 15) / 30).
 * `null` unless reps is an integer in 1..12 (DESIGN §4.5). */
export function estimate1rm(weightKgMilli: number, reps: number): number | null {
  if (!Number.isInteger(reps) || reps < 1 || reps > 12) return null;
  return divFloor(weightKgMilli * (30 + reps) + 15, 30);
}

/** The rep-load modalities: they alone have e1RM and set volume, which need reps. */
const LOAD_MODALITIES = new Set(["weight_reps", "weighted_bodyweight"]);

const repsAtLeastOne = (s: RecordSet): boolean => s.reps !== null && Number.isInteger(s.reps) && s.reps >= 1;

/** Spec 05.3 §6.2: the load modalities and the second measure each needs
 * positive before its weight can be a heaviest_weight. Gates only that type. */
const HEAVIEST_LOAD: Readonly<Record<string, (s: RecordSet) => boolean>> = {
  weight_reps: repsAtLeastOne,
  weighted_bodyweight: repsAtLeastOne,
  weight_distance: (s) => (s.distanceMMilli ?? 0) > 0,
  weight_duration: (s) => (s.durationS ?? 0) >= 1,
};

/**
 * The one definition of a set's volume (Spec 07.1 D4): reps × weight in milli,
 * for load modalities only, with reps an integer ≥ 1 and weight > 0. 07.0's
 * best_set_volume and 07.1's history totalVolume both go through it. Callers
 * pass working sets only.
 */
export function setVolumeMilli(modality: string, weightKgMilli: number | null, reps: number | null): number | null {
  if (!LOAD_MODALITIES.has(modality)) return null;
  if (reps === null || !Number.isInteger(reps) || reps < 1) return null;
  if (weightKgMilli === null || weightKgMilli <= 0) return null;
  return reps * weightKgMilli;
}

/** Sum of `setVolumeMilli` over `sets`; `null` when no set qualifies (07.1 §5). */
export function sumVolumeMilli(
  sets: Iterable<{ modality: string; weightKgMilli: number | null; reps: number | null }>,
): number | null {
  let total: number | null = null;
  for (const s of sets) {
    const v = setVolumeMilli(s.modality, s.weightKgMilli, s.reps);
    if (v !== null) total = (total ?? 0) + v;
  }
  return total;
}

/** The set's candidate value (milli) for one record type, or null when
 * ineligible (07.0 §6.1 table, D5). Exported for Spec 07.2's progress series —
 * one per-set rule for PRs and charts. */
export function setRecordValueMilli(recordType: RecordType, s: RecordSet): number | null {
  // Spec 07.1 D4: setVolumeMilli alone decides a set's volume, so the PR
  // and the history list can never disagree about which sets count.
  if (recordType === "best_set_volume") return setVolumeMilli(s.modality, s.weightKgMilli, s.reps);
  // Every other type names its rule; the `never` default makes a new record type a compile error until it has one.
  switch (recordType) {
    case "max_reps_at_weight":
      // Spec 07.5: one row per weight, computed by its own pass in computeRecords; never a per-set value here.
      return null;
    // Spec 05.3 §6.2: each new type reads one measure of one modality.
    case "max_calories": {
      const c = s.calories ?? null;
      return s.modality === "calories" && c !== null && c >= 1 ? c * 1000 : null;
    }
    case "max_distance": {
      const d = s.distanceMMilli ?? null;
      return s.modality === "weight_distance" && d !== null && d > 0 ? d : null;
    }
    case "max_duration": {
      const t = s.durationS ?? null;
      return s.modality === "weight_duration" && t !== null && t >= 1 ? t * 1000 : null;
    }
    case "heaviest_weight": {
      const w = s.weightKgMilli;
      return HEAVIEST_LOAD[s.modality]?.(s) === true && w !== null && w > 0 ? w : null;
    }
    case "max_reps": {
      const reps = repsAtLeastOne(s) ? s.reps : null;
      return s.modality === "bodyweight_reps" && reps !== null ? reps * 1000 : null;
    }
    case "best_est_1rm": {
      const reps = repsAtLeastOne(s) ? s.reps : null;
      if (!LOAD_MODALITIES.has(s.modality) || reps === null) return null;
      const w = s.weightKgMilli;
      if (w === null || w <= 0) return null;
      return estimate1rm(w, reps);
    }
    default: {
      // Compile time: a record type with no case fails here. Run time: an unchecked cast is refused, not returned.
      const unhandled: never = recordType;
      throw new Error(`setRecordValueMilli: no rule for record type ${String(unhandled)}`);
    }
  }
}

/** Contiguous per-workout runs of `sets`, in input order. Throws if a
 * workout's sets reappear after another workout began (a caller bug). */
function groupByWorkout(sets: readonly RecordSet[], caller: string): RecordSet[][] {
  const workouts: RecordSet[][] = [];
  const seen = new Set<string>();
  for (const s of sets) {
    const current = workouts[workouts.length - 1];
    if (current && current[0]!.workoutId === s.workoutId) {
      current.push(s);
      continue;
    }
    if (seen.has(s.workoutId)) {
      throw new Error(`${caller}: sets of workout ${s.workoutId} are not contiguous`);
    }
    seen.add(s.workoutId);
    workouts.push([s]);
  }
  return workouts;
}

/**
 * One lineage's records (§6.1). Walks workouts in input order; within a
 * workout the earliest best set wins (strict `>`); a workout's best becomes
 * the holder only if it beats the running best of earlier workouts.
 * Throws if a workout's sets are not contiguous (a caller bug).
 */
export function computeRecords(sets: readonly RecordSet[]): ComputedRecord[] {
  const workouts = groupByWorkout(sets, "computeRecords");

  const out: ComputedRecord[] = [];
  for (const recordType of RECORD_TYPE_VALUES) {
    if (recordType === "max_reps_at_weight") continue; // its own pass below
    let runningBest: number | null = null;
    let holder: ComputedRecord | null = null;
    for (const group of workouts) {
      const best = bestIn(recordType, group);
      if (best === null) continue;
      if (runningBest === null || best.value > runningBest) {
        holder = {
          recordType,
          valueMilli: best.value,
          unit: RECORD_UNIT_BY_TYPE[recordType],
          setId: best.set.setId,
          workoutId: best.set.workoutId,
          previousValueMilli: runningBest,
          atWeightKgMilli: null,
        };
        runningBest = best.value;
      }
    }
    if (holder) out.push(holder);
  }
  return [...out, ...repsAtWeightRecords(workouts)];
}

/** Spec 07.5 §6.1 eligibility: a rep-load set with whole reps ≥ 1 and a weight above 0 (`is_complete` ignored, 07.0 D5). */
const eligibleAtWeight = (s: RecordSet): boolean =>
  LOAD_MODALITIES.has(s.modality) && repsAtLeastOne(s) && s.weightKgMilli !== null && s.weightKgMilli > 0;

/**
 * Spec 07.5 §6.1 — most reps at each exact canonical weight, one O(sets) pass. `running` is the best reps per
 * weight over strictly-earlier workouts; a workout's best at a weight (its earliest such set) becomes the holder only
 * if it beats that. Holders below the floor are dropped, so a baseline under the floor still counts (5 → 7). Rows come
 * heaviest weight first.
 */
function repsAtWeightRecords(workouts: readonly RecordSet[][]): ComputedRecord[] {
  const running = new Map<number, number>();
  const holder = new Map<number, { reps: number; set: RecordSet; previous: number | null }>();
  for (const group of workouts) {
    const best = new Map<number, { reps: number; set: RecordSet }>();
    for (const s of group) {
      if (!eligibleAtWeight(s)) continue;
      const w = s.weightKgMilli!;
      if (s.reps! > (best.get(w)?.reps ?? 0)) best.set(w, { reps: s.reps!, set: s });
    }
    for (const [w, b] of best) {
      const previous = running.get(w) ?? null;
      if (previous === null || b.reps > previous) {
        holder.set(w, { ...b, previous });
        running.set(w, b.reps);
      }
    }
  }
  return [...holder.entries()]
    .filter(([, h]) => h.reps >= REPS_AT_WEIGHT_MIN_REPS)
    .sort(([a], [b]) => b - a)
    .map(([w, h]) => ({
      recordType: "max_reps_at_weight" as const,
      valueMilli: h.reps * 1000,
      unit: RECORD_UNIT_BY_TYPE.max_reps_at_weight,
      setId: h.set.setId,
      workoutId: h.set.workoutId,
      previousValueMilli: h.previous === null ? null : h.previous * 1000,
      atWeightKgMilli: w,
    }));
}

/** One chart point (Spec 07.2 §5): a workout's best per metric, integer milli. */
export interface ProgressPointMilli {
  workoutId: string;
  topSetWeightMilli: number | null;
  bestE1rmMilli: number | null;
  /** A SESSION SUM (sumVolumeMilli) — not best_set_volume's single set. */
  totalVolumeMilli: number | null;
  /** reps × 1000, bodyweight_reps only. */
  maxRepsMilli: number | null;
  /** calories × 1000, calories only (Spec 05.3 §6.5). */
  maxCaloriesMilli: number | null;
  /** meters × 1000, weight_distance only. */
  maxDistanceMilli: number | null;
  /** seconds × 1000, weight_duration only. */
  maxDurationMilli: number | null;
}

/**
 * A workout's best set of one type: the highest positive `setRecordValueMilli`, the first set on a tie (strict `>`),
 * or `null` when none is positive. computeRecords and the progress series both use it.
 */
export function bestIn(recordType: RecordType, group: readonly RecordSet[]): { value: number; set: RecordSet } | null {
  let best: { value: number; set: RecordSet } | null = null;
  for (const s of group) {
    const v = setRecordValueMilli(recordType, s);
    if (v !== null && v > 0 && (best === null || v > best.value)) best = { value: v, set: s };
  }
  return best;
}

/** The workout's best value of one type (computeRecords' own `v > 0` guard). */
function bestOf(recordType: RecordType, group: readonly RecordSet[]): number | null {
  return bestIn(recordType, group)?.value ?? null;
}

/**
 * Spec 07.2 §6.2 — one point per workout, in input order, from the SAME
 * per-set function as computeRecords, so the series max of topSetWeight /
 * bestE1rm / maxReps equals the heaviest_weight / best_est_1rm / max_reps PR
 * (AC14), and likewise maxCalories / maxDistance / maxDuration (Spec 05.3 AC32). Input: one lineage's working sets, sorted as computeRecords needs.
 * Each point depends only on its own workout, so a date-range filter upstream
 * changes which points appear, never their values (D10).
 */
export function progressPoints(sets: readonly RecordSet[]): ProgressPointMilli[] {
  return groupByWorkout(sets, "progressPoints").map((group) => ({
    workoutId: group[0]!.workoutId,
    topSetWeightMilli: bestOf("heaviest_weight", group),
    bestE1rmMilli: bestOf("best_est_1rm", group),
    totalVolumeMilli: sumVolumeMilli(group),
    maxRepsMilli: bestOf("max_reps", group),
    maxCaloriesMilli: bestOf("max_calories", group),
    maxDistanceMilli: bestOf("max_distance", group),
    maxDurationMilli: bestOf("max_duration", group),
  }));
}

/** A set as the finished-edit predicate sees it. Which measures matter depends on the
 * modality (Spec 05.3 §6.4); `is_complete` and `rpe` never do. */
export interface RecordRelevantSet {
  setType: SetType;
  /** The parent workout_exercise's modality_snapshot. */
  modality: string;
  reps: number | null;
  weightKgMilli: number | null;
  distanceMMilli: number | null;
  durationS: number | null;
  calories: number | null;
}

type RecordMeasure = "reps" | "weight" | "distance" | "duration" | "calories";

/** Spec 05.3 §6.4 — the measures each modality's records read (§6.2); every other measure is inert. */
export const RECORD_MEASURES_BY_MODALITY: Readonly<Record<Modality, readonly RecordMeasure[]>> = {
  weight_reps: ["reps", "weight"],
  bodyweight_reps: ["reps"],
  weighted_bodyweight: ["reps", "weight"],
  duration: [],
  distance_duration: [],
  calories: ["calories"],
  weight_distance: ["weight", "distance"],
  weight_duration: ["weight", "duration"],
};

const MEASURE_FIELD: Readonly<Record<RecordMeasure, (s: RecordRelevantSet) => number | null>> = {
  reps: (s) => s.reps,
  weight: (s) => s.weightKgMilli,
  distance: (s) => s.distanceMMilli,
  duration: (s) => s.durationS,
  calories: (s) => s.calories,
};

/**
 * Spec 07.4 §6.2 / AC8 — whether a finished-workout set write can change any record, so an
 * edit that cannot (an rpe-only patch, a warm-up) skips the lineage recompute. `null` means the
 * set does not exist on that side (a create or a delete). Spec 05.3 §6.4: only the measures the
 * set's modality records read are compared, so a legacy distance or duration edit stays a no-op.
 */
export function setChangeAffectsRecords(before: RecordRelevantSet | null, after: RecordRelevantSet | null): boolean {
  const wasWorking = before?.setType === "working";
  const isWorking = after?.setType === "working";
  if (!wasWorking && !isWorking) return false;
  if (before === null || after === null || wasWorking !== isWorking) return true;
  const measures = RECORD_MEASURES_BY_MODALITY[after.modality as Modality] ?? [];
  return measures.some((m) => MEASURE_FIELD[m](before) !== MEASURE_FIELD[m](after));
}

/** Spec 07.3 / 07.6: the one record type History's count never counts. The API binds it into its SQL; `liftsWithBeatenRecords` reads it. */
export const HISTORY_COUNT_EXCLUDES: RecordType = "best_set_volume";

/**
 * Spec 07.6 D6: History's `recordCount` rule over DTOs — the number of lifts (lineage roots, `exerciseId`) holding at
 * least one beaten record other than set volume. A record is beaten when it has a `previousValue` (07.0 D16); a
 * first-ever number beat nothing. No arithmetic on record values: a gain that rounds away on screen still counts (D9).
 * Takes any row with these three fields, so a `PersonalRecord` DTO and the API's repository row both fit.
 */
export function liftsWithBeatenRecords(
  records: readonly { readonly exerciseId: string; readonly recordType: RecordType; readonly previousValue: number | null }[],
): number {
  const lifts = new Set<string>();
  for (const r of records) if (r.recordType !== HISTORY_COUNT_EXCLUDES && r.previousValue !== null) lifts.add(r.exerciseId);
  return lifts.size;
}
