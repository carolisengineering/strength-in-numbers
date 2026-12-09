import { DISTANCE_UNIT_VALUES, WEIGHT_UNIT_VALUES, type DistanceUnit, type WeightUnit } from "@sin/core";

import type { SegmentedOption } from "../../ui/Segmented";

/**
 * Minor 445: the unit lists every unit strip offers (sets, the routine plan, Profile), in one neutral home: `routines/`
 * may not import `workouts/`.
 */
export const WEIGHT_UNIT_OPTIONS: readonly SegmentedOption<WeightUnit>[] = WEIGHT_UNIT_VALUES.map((unit) => ({ value: unit, label: unit }));

/** Spec 05.3 D20: ft joins m, km, mi. */
export const DISTANCE_UNIT_OPTIONS: readonly SegmentedOption<DistanceUnit>[] = DISTANCE_UNIT_VALUES.map((unit) => ({ value: unit, label: unit }));
