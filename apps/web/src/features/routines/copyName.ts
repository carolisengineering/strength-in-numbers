import type { Routine } from "@sin/core";

import { firstFreeName } from "./freeName";

/** One trailing " (copy)" or " (copy n)", any case. */
const COPY_SUFFIX = / \(copy(?: \d+)?\)$/i;

/**
 * Spec 10.10 AC3: "{name} (copy)", else the first free "{name} (copy N)" from 2, cut so the suffix fits in 80. A name
 * that is already a copy counts on from its base ("Push A (copy)" → "Push A (copy 2)", #450).
 */
export function copyName(name: string, routines: readonly Routine[]): string {
  return firstFreeName(
    name.trim().replace(COPY_SUFFIX, ""),
    routines.map((r) => r.name),
    (n) => (n === 1 ? " (copy)" : ` (copy ${n})`),
  );
}
