import {
  AggregationType,
  createAllowListAttributesProcessor,
  type ViewOptions,
} from "@opentelemetry/sdk-metrics";
import { TELEMETRY_EVENTS } from "@sin/core";
import { toAttributeKey } from "./app-events.js";
import { INSTRUMENTS } from "./metrics.js";

/**
 * Spec 13.0 §6.3 / §6.11 (D13 option 1). Each kept instrument gets a View that
 * (a) allowlists its attributes (AC8) and (b) renames it to a Prometheus-style
 * name that already ends in its unit, so the JS Prometheus exporter (no unit
 * suffixing) and Grafana Cloud's OTLP translation (adds the unit suffix only if
 * missing) yield the same series. Dashboards / alerts in ops/grafana/ query these
 * names — renaming one is a breaking change to them (§3).
 */
export const METRIC_NAMES = {
  httpDuration: "http_server_request_duration_seconds",
  eventLoopP99: "nodejs_eventloop_delay_p99_seconds",
  heapUsed: "v8js_memory_heap_used_bytes",
  gcDuration: "v8js_gc_duration_seconds",
  processStart: "sin_process_start_time_seconds",
  workoutsStarted: "sin_workouts_started",
  workoutsFinished: "sin_workouts_finished",
  setsLogged: "sin_sets_logged",
  // Spec 13.3 — API CPU and DB connection pool (the exporter adds `_total` to the counters).
  processCpu: "sin_process_cpu_seconds",
  cpuThrottled: "sin_container_cpu_throttled_seconds",
  dbPoolConnections: "sin_db_pool_connections",
  dbPoolWaiting: "sin_db_pool_waiting",
  dbPoolLimit: "sin_db_pool_limit",
  dbPoolWaitSeconds: "sin_db_pool_wait_seconds",
  dbPoolWaits: "sin_db_pool_waits",
  // Spec 13.2 — app events and Web Vitals (the exporter adds `_total` to the two counters).
  appEvents: "sin_app_events",
  appEventTiming: "sin_app_event_timing_milliseconds",
  appWebVitalDuration: "sin_app_web_vital_duration_milliseconds",
  appWebVitalCls: "sin_app_web_vital_cls",
  appDropped: "sin_app_dropped",
} as const;

/** Spec 13.2 §6.2 — bucket edges for the app histograms (AC10: at most 12 each). */
export const APP_TIMING_BUCKETS_MS: readonly number[] = [100, 250, 500, 1000, 2000, 4000, 8000, 15000, 30000, 60000];
export const WEB_VITAL_DURATION_BUCKETS_MS: readonly number[] = [100, 200, 500, 1000, 2500, 4000, 8000];
export const WEB_VITAL_CLS_BUCKETS: readonly number[] = [0.01, 0.05, 0.1, 0.25, 0.5, 1];

/** Spec 13.2 AC10 — `sin.app.events`' attribute keys: `event`, `status_class` and every label in the table. */
export function appEventAttributeKeys(): string[] {
  const keys = new Set(["event", "status_class"]);
  for (const rule of Object.values(TELEMETRY_EVENTS)) for (const k of Object.keys(rule.labels ?? {})) keys.add(toAttributeKey(k));
  return [...keys].sort();
}

/** Spec 13.2 AC10 — `sin.app.event_timing`'s attribute keys: `event` and every histogram label. */
export function appTimingAttributeKeys(): string[] {
  const keys = new Set(["event"]);
  for (const rule of Object.values(TELEMETRY_EVENTS)) for (const k of rule.histogramLabels ?? []) keys.add(toAttributeKey(k));
  return [...keys].sort();
}

const keep = (instrumentName: string, name: string, attrs: string[]): ViewOptions => ({
  instrumentName,
  name,
  attributesProcessors: [createAllowListAttributesProcessor(attrs)],
});

/** A `keep` View with explicit histogram bucket edges (Spec 13.2). */
const keepHistogram = (instrumentName: string, name: string, attrs: string[], boundaries: readonly number[]): ViewOptions => ({
  ...keep(instrumentName, name, attrs),
  aggregation: { type: AggregationType.EXPLICIT_BUCKET_HISTOGRAM, options: { boundaries: [...boundaries] } },
});

export function buildViews(): ViewOptions[] {
  return [
    keep("http.server.request.duration", METRIC_NAMES.httpDuration, [
      "http.request.method",
      "http.route",
      "http.response.status_code",
      "error.type",
    ]),
    keep("nodejs.eventloop.delay.p99", METRIC_NAMES.eventLoopP99, []),
    keep("v8js.memory.heap.used", METRIC_NAMES.heapUsed, ["v8js.heap.space.name"]),
    keep("v8js.gc.duration", METRIC_NAMES.gcDuration, ["v8js.gc.type"]),
    keep(INSTRUMENTS.processStart, METRIC_NAMES.processStart, []),
    keep(INSTRUMENTS.workoutsStarted, METRIC_NAMES.workoutsStarted, []),
    keep(INSTRUMENTS.workoutsFinished, METRIC_NAMES.workoutsFinished, []),
    keep(INSTRUMENTS.setsLogged, METRIC_NAMES.setsLogged, ["modality"]),
    keep(INSTRUMENTS.processCpu, METRIC_NAMES.processCpu, ["cpu.mode"]),
    keep(INSTRUMENTS.cpuThrottled, METRIC_NAMES.cpuThrottled, []),
    keep(INSTRUMENTS.dbPoolConnections, METRIC_NAMES.dbPoolConnections, ["state"]),
    keep(INSTRUMENTS.dbPoolWaiting, METRIC_NAMES.dbPoolWaiting, []),
    keep(INSTRUMENTS.dbPoolLimit, METRIC_NAMES.dbPoolLimit, []),
    keep(INSTRUMENTS.dbPoolWaitSeconds, METRIC_NAMES.dbPoolWaitSeconds, []),
    keep(INSTRUMENTS.dbPoolWaits, METRIC_NAMES.dbPoolWaits, []),
    keep(INSTRUMENTS.appEvents, METRIC_NAMES.appEvents, appEventAttributeKeys()),
    keepHistogram(INSTRUMENTS.appEventTiming, METRIC_NAMES.appEventTiming, appTimingAttributeKeys(), APP_TIMING_BUCKETS_MS),
    keepHistogram(INSTRUMENTS.appWebVitalDuration, METRIC_NAMES.appWebVitalDuration, ["vital", "form"], WEB_VITAL_DURATION_BUCKETS_MS),
    keepHistogram(INSTRUMENTS.appWebVitalCls, METRIC_NAMES.appWebVitalCls, ["form"], WEB_VITAL_CLS_BUCKETS),
    keep(INSTRUMENTS.appDropped, METRIC_NAMES.appDropped, ["reason"]),
    // Catch-all: every instrument also gets this stream, which is dropped. An
    // instrument with no `keep` View above therefore exports nothing (AC8).
    { instrumentName: "*", aggregation: { type: AggregationType.DROP } },
  ];
}
