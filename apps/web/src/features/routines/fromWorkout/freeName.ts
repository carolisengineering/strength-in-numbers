import { cutName, ROUTINE_NAME_MAX } from "@sin/core";

const keyOf = (name: string): string => name.trim().toLowerCase();

/**
 * Spec 10.9 AC7: `name` if no routine has it (compared trimmed and without case, like `nameTaken`), else
 * "name (2)", "name (3)" …, the name cut so the suffix fits in `ROUTINE_NAME_MAX`. The server's
 * `409 routine-name-taken` still guards the Save.
 */
export function freeRoutineName(name: string, taken: readonly string[]): string {
  const used = new Set(taken.map(keyOf));
  if (!used.has(keyOf(name))) return name;
  for (let n = 2; ; n += 1) {
    const suffix = ` (${n})`;
    const candidate = cutName(name, ROUTINE_NAME_MAX - suffix.length) + suffix;
    if (!used.has(keyOf(candidate))) return candidate;
  }
}
