/**
 * Refactor 2 PR 7: `fn` for the first call only, with that call's arguments; every later call does nothing. The latch
 * is spent before `fn` runs, so a `fn` that throws is not called again. The workout stores use it to report their
 * first storage failure and stay quiet after.
 */
export function once<A extends unknown[]>(fn: (...args: A) => void): (...args: A) => void {
  let called = false;
  return (...args: A) => {
    if (called) return;
    called = true;
    fn(...args);
  };
}
