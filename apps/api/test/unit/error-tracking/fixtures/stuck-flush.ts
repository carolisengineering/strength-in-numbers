/**
 * Spec 13.1 AC6, Review focus 1: a failed boot while Sentry never answers. The sender's flush never settles and nothing
 * else is open, so only the tracker's own timer holds the process until `process.exit(1)`. Run by `flush-exit.test.ts`.
 */
import { createErrorTracker } from "../../../../src/error-tracking/tracker.js";

const tracker = await createErrorTracker({
  config: { enabled: true, dsn: "https://k@o1.ingest.us.sentry.io/2", environment: "staging", release: undefined, bootCheck: false },
  logger: { info: () => {}, warn: () => {} },
  load: async () => ({ send: () => {}, flush: () => new Promise(() => {}) }),
});

async function main(): Promise<void> {
  throw new Error("boot failed");
}

main().catch(async () => {
  tracker.capture({ event: "startup_failed", origin: "startup" });
  await tracker.flush(300);
  process.exit(1);
});
