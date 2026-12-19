/**
 * Spec 13.1 AC6, Review focus 1: a failed boot while Sentry never answers. The sender's flush never settles and nothing
 * else is open, so only the tracker's own timer holds the process until `process.exit(1)`. The 2 s bound is
 * `ERROR_FLUSH_MS`, which `reportStartupFailure` uses. Run by `flush-exit.test.ts`.
 */
import { createErrorTracker } from "../../../../src/error-tracking/tracker.js";
import { reportStartupFailure } from "../../../../src/startup-failure.js";

const tracker = await createErrorTracker({
  config: { enabled: true, dsn: "https://k@o1.ingest.us.sentry.io/2", environment: "staging", release: undefined, bootCheck: false },
  logger: { info: () => {}, warn: () => {} },
  load: async () => ({ send: () => {}, flush: () => new Promise(() => {}) }),
});

async function main(): Promise<void> {
  throw new Error("boot failed");
}

// As server.ts's catch does, through the function production runs (final review): capture, flush (2 s), then exit 1.
main().catch(async (err: unknown) => {
  try {
    await reportStartupFailure(err, { fatal: () => {} }, () => {}, tracker);
  } finally {
    process.exit(1);
  }
});
