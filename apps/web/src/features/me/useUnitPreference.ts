import type { UnitPreference } from "@sin/core";
import { useMe } from "./useMe";

/** The lifter's unit: the `me` row's preference, or "kg" until it has loaded. */
export function useUnitPreference(): UnitPreference {
  return useMe().data?.unitPreference ?? "kg";
}
