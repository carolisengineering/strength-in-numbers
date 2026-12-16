/**
 * Spec 07.2 AC19 — progress series latency over ~2 years of one exercise.
 * A dev tool, not a CI gate. Needs Docker (Testcontainers):
 *   PATH="$HOME/.docker/bin:$PATH" pnpm --filter @sin/api run bench:progress
 */
import { createPersonalRecordRepository } from "../src/repositories/personal-record.prisma.js";
import { createScopedDb } from "../src/db/scoped.js";
import { assertMeasuringAsApp, benchLoginLine } from "./lib/bench-login.js";
import { startIntegrationDb } from "../test/integration/helpers.js";
import { insertExercise, insertUser, logWorkout } from "../test/integration/records-helpers.js";
import { percentile, timeRuns } from "./lib/bench.js";
import { DAY_MS } from "../src/util.js";

const SESSIONS = 200; // ~2 years at two sessions a week
const RUNS = 50;

const db = await startIntegrationDb();
try {
  const user = await insertUser(db);
  const bench = await insertExercise(db);
  const noise = await Promise.all([0, 1, 2, 3, 4].map(() => insertExercise(db)));
  const firstAt = Date.now() - (SESSIONS + 1) * 3.5 * DAY_MS;
  for (let n = 0; n < SESSIONS; n++) {
    await logWorkout(db, user, {
      startedAt: new Date(firstAt + n * 3.5 * DAY_MS),
      exercises: [bench, ...noise].map((exerciseId) => ({
        exerciseId,
        sets: Array.from({ length: 4 }, (_, s) => ({ reps: 5 + (s % 3), weight: 60 + (n % 40) + s * 2.5 })),
      })),
    });
  }
  // Spec 21.1 AC37: measured through sin_app with RLS on, as server.ts wires it; fixtures stay on the owner client.
  process.stdout.write(`${benchLoginLine(await assertMeasuringAsApp(db.app))}\n`);
  const repo = createPersonalRecordRepository(createScopedDb(db.app));
  // Spec 21.1: RLS hides rows rather than failing, and an empty series would be fast and measure nothing.
  if (JSON.stringify(await repo.getProgressSeries(user, bench, {})).length < 1_000) throw new Error("the progress series came back empty");
  const t = await timeRuns(RUNS, async () => {
    await repo.getProgressSeries(user, bench, {});
  });
  const pct = (p: number) => percentile(t, p);
  process.stdout.write(
    `progress series over ${SESSIONS} sessions (4 sets, 5 noise exercises): p50 ${pct(50).toFixed(1)} ms, p99 ${pct(99).toFixed(1)} ms\n`,
  );
} finally {
  await db.stop();
}
