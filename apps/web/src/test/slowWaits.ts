/**
 * Minor 1253: one wait on a slow CI runner under coverage gets the suite's usual 5 s (#385, minor 730), and a test that
 * makes one such wait needs a limit longer than the wait, or Vitest's own limit ends it first.
 */
export const SLOW_WAIT_MS = 5000;
/** The test limit for a test that makes one `SLOW_WAIT_MS` wait, with room for the rest of the test. */
export const SLOW_TEST_LIMIT_MS = 2 * SLOW_WAIT_MS;
