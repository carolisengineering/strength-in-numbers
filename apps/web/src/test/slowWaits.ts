/**
 * Minor 1253: one wait on a slow CI runner under coverage gets the suite's usual 5 s (#385, minor 730), and a test that
 * makes such waits needs a limit longer than all of them together, or Vitest's own limit ends it first.
 */
export const SLOW_WAIT_MS = 5000;
/** The test limit for a test that makes `waits` such waits in a row: each wait's 5 s, plus 5 s for the rest of it. */
export const slowTestLimit = (waits: number): number => (waits + 1) * SLOW_WAIT_MS;
/** The test limit for a test that makes one `SLOW_WAIT_MS` wait. */
export const SLOW_TEST_LIMIT_MS = slowTestLimit(1);
