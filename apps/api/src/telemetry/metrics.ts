import { metrics, type Counter, type Meter, type MeterProvider } from "@opentelemetry/api";

/**
 * Spec 13.0 §6.4 — business counters, incremented beside the existing
 * workout_started / workout_finished / set_created log events (D10). With the
 * SDK off the global provider is a no-op, so call sites need no guards.
 *
 * Instruments are re-created whenever the global MeterProvider changes: the
 * OTel API has no proxy meter, so instruments made before the SDK registers
 * would stay no-ops forever (and tests swap providers).
 */
export const METER_NAME = "sin-api";

/**
 * The `sin.*` instrument names, one table: the create calls below, `db-pool.ts`, `runtime-pressure.ts` and every `keep`
 * View in `views.ts` read it, so an instrument can't be created under a name with no View (it would export nothing,
 * AC8). Keys follow `METRIC_NAMES`, the exported names they become.
 */
export const INSTRUMENTS = {
  processStart: "sin.process.start_time",
  workoutsStarted: "sin.workouts.started",
  workoutsFinished: "sin.workouts.finished",
  setsLogged: "sin.sets.logged",
  processCpu: "sin.process.cpu.time",
  cpuThrottled: "sin.container.cpu.throttled",
  dbPoolConnections: "sin.db.pool.connections",
  dbPoolWaiting: "sin.db.pool.waiting",
  dbPoolLimit: "sin.db.pool.limit",
  dbPoolWaitSeconds: "sin.db.pool.wait",
  dbPoolWaits: "sin.db.pool.waits",
  // Spec 13.2 — app events and Web Vitals (`app-events.ts`)
  appEvents: "sin.app.events",
  appEventTiming: "sin.app.event_timing",
  appWebVitalDuration: "sin.app.web_vital.duration",
  appWebVitalCls: "sin.app.web_vital.cls",
  appDropped: "sin.app.dropped",
} as const;

let cache: { provider: MeterProvider; started: Counter; finished: Counter; sets: Counter } | undefined;

function instruments() {
  const provider = metrics.getMeterProvider();
  if (cache?.provider !== provider) {
    const meter = provider.getMeter(METER_NAME);
    cache = {
      provider,
      started: meter.createCounter(INSTRUMENTS.workoutsStarted, { description: "Workouts started (fresh creates only)" }),
      finished: meter.createCounter(INSTRUMENTS.workoutsFinished, { description: "Workouts finished" }),
      sets: meter.createCounter(INSTRUMENTS.setsLogged, { description: "Sets logged, by exercise modality" }),
    };
  }
  return cache;
}

export function recordWorkoutStarted(): void {
  instruments().started.add(1);
}
export function recordWorkoutFinished(): void {
  instruments().finished.add(1);
}
/** `modality` is the set's modality snapshot — a fixed enum (bounded cardinality). */
export function recordSetLogged(modality: string): void {
  instruments().sets.add(1, { modality });
}

/** Restart annotations (§6.8): a constant per process; changes ⇒ the process restarted. */
export function registerProcessStartTime(meter: Meter, startSeconds = Math.round(Date.now() / 1000)): void {
  meter
    .createObservableGauge(INSTRUMENTS.processStart, { description: "Process start time, Unix seconds" })
    .addCallback((r) => r.observe(startSeconds));
}
