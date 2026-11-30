import type { Routine } from "@sin/core";

import { firstFreeName } from "./freeName";

/** Spec 10.10 AC3: "{name} (copy)", else the first free "{name} (copy N)" from 2, cut so the suffix fits in 80. */
export function copyName(name: string, routines: readonly Routine[]): string {
  return firstFreeName(
    name.trim(),
    routines.map((r) => r.name),
    (n) => (n === 1 ? " (copy)" : ` (copy ${n})`),
  );
}
