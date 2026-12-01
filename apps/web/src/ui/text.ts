/** Small text helpers the app's copy shares (refactor PR 3a). */

/** "1 set", "0 sets", "2 sets": the count, then the one form for exactly one and the many form otherwise. */
export const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** "A", "A and B", "A, B and C" (no Oxford comma); "" for none. */
export function joinList(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${items.at(-1)!}`;
}
