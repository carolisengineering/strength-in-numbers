import { cutName, ROUTINE_NAME_MAX } from "@sin/core";

const keyOf = (name: string): string => name.trim().toLowerCase();

/** True when a name in `taken` matches `name`, compared trimmed and without case (minor 1114). */
const isTaken = (name: string, taken: readonly string[]): boolean => taken.some((t) => keyOf(t) === keyOf(name));

/**
 * Specs 10.9 AC7, 10.10 AC3: the first of `name + suffixOf(1)`, `name + suffixOf(2)`, … that no name in `taken`
 * has (compared trimmed and without case, like `nameTaken`), the name cut (whole graphemes) so each suffix fits in
 * `ROUTINE_NAME_MAX`. The server's `409 routine-name-taken` still guards the Save.
 */
export function firstFreeName(name: string, taken: readonly string[], suffixOf: (n: number) => string): string {
  return firstFree(name, taken, suffixOf).name;
}

/** `firstFreeName`'s loop, also saying whether `name` was shortened to fit its suffix (minor 838). */
function firstFree(name: string, taken: readonly string[], suffixOf: (n: number) => string): FreeName {
  const takenKeys = new Set(taken.map(keyOf)); // built once, not once per candidate (minor 1157)
  for (let n = 1; ; n += 1) {
    const suffix = suffixOf(n);
    const base = cutName(name, ROUTINE_NAME_MAX - suffix.length);
    const candidate = base + suffix;
    if (!takenKeys.has(keyOf(candidate))) return { name: candidate, cut: base !== name };
  }
}

/** A free name, and whether the name it came from was cut to make room for its suffix. */
export interface FreeName {
  readonly name: string;
  readonly cut: boolean;
}

/** "name", "name (2)", "name (3)" … (minor 1113) */
const plainSuffix = (n: number): string => (n === 1 ? "" : ` (${n})`);

/** "base (2)", "base (3)" … (minor 1113) */
const fromTwo = (n: number): string => ` (${n + 1})`;

/**
 * One trailing " (n)": any whitespace, then a bare one- or two-digit number in brackets, after at least one other
 * character (minor 1111). A longer number is part of the name ("Smolov Jr (2025)", "Wendler (531)"), so it is kept
 * (#450 review).
 */
const NUMBERED = /^(.*\S)\s+\(\d{1,2}\)$/;

/**
 * Spec 10.9 AC7: `name` if no routine has it, else "name (2)", "name (3)" …. A taken name that already ends in
 * " (n)" takes the first free "base (2)", "base (3)" … instead ("Push Day (2)" → "Push Day (3)", #450), never the
 * bare base. Minor 838: `cut` is true when the name was shortened to fit its suffix; Spec 10.9's route shows the
 * name-cut line for it.
 */
export function freeRoutineName(name: string, taken: readonly string[]): FreeName {
  const trimmed = name.trim(); // minor 1112: both paths take the trimmed name
  const base = NUMBERED.exec(trimmed)?.[1];
  if (base === undefined || !isTaken(trimmed, taken)) return firstFree(trimmed, taken, plainSuffix);
  return firstFree(base, taken, fromTwo);
}
