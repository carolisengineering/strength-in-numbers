import { cutName, ROUTINE_NAME_MAX } from "@sin/core";

const keyOf = (name: string): string => name.trim().toLowerCase();

/**
 * Specs 10.9 AC7, 10.10 AC3: the first of `name + suffixOf(1)`, `name + suffixOf(2)`, … that no name in `taken`
 * has (compared trimmed and without case, like `nameTaken`), the name cut (whole graphemes) so each suffix fits in
 * `ROUTINE_NAME_MAX`. The server's `409 routine-name-taken` still guards the Save.
 */
export function firstFreeName(name: string, taken: readonly string[], suffixOf: (n: number) => string): string {
  const used = new Set(taken.map(keyOf));
  for (let n = 1; ; n += 1) {
    const suffix = suffixOf(n);
    const candidate = cutName(name, ROUTINE_NAME_MAX - suffix.length) + suffix;
    if (!used.has(keyOf(candidate))) return candidate;
  }
}

/** One trailing " (n)": a space, then a bare number in brackets, after at least one other character. */
const NUMBERED = /^(.*\S) \(\d+\)$/;

/**
 * Spec 10.9 AC7: `name` if no routine has it, else "name (2)", "name (3)" …. A taken name that already ends in
 * " (n)" counts on from its base instead ("Push Day (2)" → "Push Day (3)", #450), never offering the bare base.
 */
export function freeRoutineName(name: string, taken: readonly string[]): string {
  const base = NUMBERED.exec(name.trim())?.[1];
  if (base === undefined || !taken.some((t) => keyOf(t) === keyOf(name))) return firstFreeName(name, taken, (n) => (n === 1 ? "" : ` (${n})`));
  return firstFreeName(base, taken, (n) => ` (${n + 1})`);
}
