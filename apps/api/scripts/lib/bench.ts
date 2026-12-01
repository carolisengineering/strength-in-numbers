/** The latency arithmetic the `bench:*` scripts share. Each bench keeps its own setup, seeding and report line. */

/** The p-th percentile (nearest rank) of `samples`, over a sorted copy; the caller's array is left as it was. */
export function percentile(samples: readonly number[], p: number): number {
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]!;
}

/** Runs `fn` `n` times in order (passing the run index) and returns each call's wall time in ms (`performance.now`). */
export async function timeRuns(n: number, fn: (run: number) => Promise<void>): Promise<number[]> {
  const samples: number[] = [];
  for (let r = 0; r < n; r++) {
    const t0 = performance.now();
    await fn(r);
    samples.push(performance.now() - t0);
  }
  return samples;
}
