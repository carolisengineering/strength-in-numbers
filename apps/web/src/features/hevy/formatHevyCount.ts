/**
 * Minor 780: the Hevy screens' counts ("1,234 workouts"), grouped the en-US way to match the rest of their copy. The date
 * scan (`ui/dateText.scan.test.ts`) exempts this file for its one count call only, and fails on any other date builder
 * here (minor 786). Named apart from `features/workouts/format.ts`' `formatCount`, so an import by name can't pick the
 * wrong grouping.
 */
export function formatHevyCount(n: number): string {
  return n.toLocaleString("en-US");
}
