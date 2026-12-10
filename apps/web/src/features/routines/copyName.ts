import type { Routine } from "@sin/core";

import { firstFreeName } from "./freeName";

/**
 * One trailing " (copy)" or " (copy n)", with a one- or two-digit n, any case, and any whitespace before the bracket
 * and before n (minors 1111, 1156); a longer number is part of the name.
 */
const COPY_SUFFIX = /\s+\(copy(?:\s+\d{1,2})?\)$/i;

/**
 * Spec 10.10 AC3: "{name} (copy)", else the first free "{name} (copy N)" from 2, cut so the suffix fits in 80. A name
 * that is already a copy numbers from its base ("Push A (copy)" → "Push A (copy 2)", #450).
 */
export function copyName(name: string, routines: readonly Routine[]): string {
  return firstFreeName(
    name.trim().replace(COPY_SUFFIX, ""),
    // The source's own name is always taken, even when the list lacks it (failed or stale), so the copy never
    // shares it and the rename always arms the leave guard (Spec 10.10 AC5, #450 review).
    [name, ...routines.map((r) => r.name)],
    (n) => (n === 1 ? " (copy)" : ` (copy ${n})`),
  );
}
