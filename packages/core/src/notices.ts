/** A code and how many times it happened (never 0 in a result). */
export interface CodeCount<C extends string> {
  code: C;
  count: number;
}

/** Counts codes; `list()` is in the declared order with zero counts left out. */
export class CodeCounter<C extends string> {
  private readonly counts = new Map<C, number>();

  constructor(private readonly order: readonly C[]) {}

  add(code: C, n = 1): void {
    this.counts.set(code, (this.counts.get(code) ?? 0) + n);
  }

  list(): CodeCount<C>[] {
    return this.order.flatMap((code) => {
      const count = this.counts.get(code) ?? 0;
      return count > 0 ? [{ code, count }] : [];
    });
  }
}
