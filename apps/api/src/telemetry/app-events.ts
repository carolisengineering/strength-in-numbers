import { metrics, type Counter, type Histogram, type MeterProvider } from "@opentelemetry/api";
import {
  CLS_MAX,
  TELEMETRY_EVENTS,
  TELEMETRY_VALUE_MAX,
  type FormFactor,
  type TelemetryBatch,
  type TelemetryEventRule,
} from "@sin/core";
import { INSTRUMENTS, METER_NAME } from "./metrics.js";

/**
 * Spec 13.2 — app events and Web Vitals from `POST /v1/telemetry`, turned into the `sin.app.*`
 * series by `@sin/core`'s `TELEMETRY_EVENTS`. Nothing about the sender is recorded: the batch is
 * all this module sees. With the SDK off the global provider is a no-op.
 */

/** Spec 13.2 AC11 — the most series these instruments may export (a test computes the worst case). */
export const TELEMETRY_SERIES_CEILING = 2500;

/** Why `sin.app.dropped` counted an item. `bad_batch` is a whole batch the route refused (Spec 13.2 AC4). */
export const DROP_REASONS = ["unknown_event", "unknown_prop", "bad_timing", "bad_vital", "bad_batch"] as const;
export type DropReason = (typeof DROP_REASONS)[number];
type Attrs = Record<string, string | boolean>;

export type AppObservation =
  | { kind: "event"; attributes: Attrs }
  | { kind: "timing"; value: number; attributes: Attrs }
  | { kind: "vital_duration"; value: number; attributes: { vital: "LCP" | "INP"; form: FormFactor } }
  | { kind: "vital_cls"; value: number; attributes: { form: FormFactor } }
  | { kind: "dropped"; attributes: { reason: DropReason } };

/** A property name as a metric attribute key: `fromRoutine` → `from_routine`. */
export function toAttributeKey(prop: string): string {
  return prop.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
}

const dropped = (reason: DropReason): AppObservation => ({ kind: "dropped", attributes: { reason } });

function statusClass(status: unknown, zero: "none" | "blocked"): string {
  if (typeof status !== "number") return "other";
  if (status === 0) return zero;
  if (status >= 400 && status <= 499) return "4xx";
  if (status >= 500 && status <= 599) return "5xx";
  return "other";
}

function observeEvent(rule: TelemetryEventRule, name: string, props: Readonly<Record<string, unknown>>): AppObservation[] {
  const out: AppObservation[] = [];
  const labels = rule.labels ?? {};
  const attributes: Attrs = { event: name };
  const labelValues: Attrs = {};
  for (const [key, value] of Object.entries(props)) {
    if (Object.hasOwn(labels, key)) {
      const allowed = labels[key]!;
      const recorded = (typeof value === "string" || typeof value === "boolean") && allowed.includes(value) ? value : "other";
      attributes[toAttributeKey(key)] = recorded;
      labelValues[key] = recorded;
    } else if (key === "status" && rule.status !== undefined) {
      attributes.status_class = statusClass(value, rule.status.zero);
    } else if (key !== rule.timing && !(rule.dropped ?? []).includes(key)) {
      out.push(dropped("unknown_prop"));
    }
  }
  out.unshift({ kind: "event", attributes });
  if (rule.timing !== undefined && Object.hasOwn(props, rule.timing)) {
    const value = props[rule.timing];
    if (typeof value === "number" && value >= 0 && value <= TELEMETRY_VALUE_MAX) {
      const timingAttrs: Attrs = { event: name };
      for (const key of rule.histogramLabels ?? []) {
        if (Object.hasOwn(labelValues, key)) timingAttrs[toAttributeKey(key)] = labelValues[key]!;
      }
      out.push({ kind: "timing", value, attributes: timingAttrs });
    } else {
      out.push(dropped("bad_timing"));
    }
  }
  return out;
}

/** Spec 13.2 AC5–AC9 — what a parsed batch records, in item order. Pure. */
export function observeBatch(batch: TelemetryBatch): AppObservation[] {
  const out: AppObservation[] = [];
  for (const { name, props } of batch.events ?? []) {
    if (!Object.hasOwn(TELEMETRY_EVENTS, name)) {
      out.push(dropped("unknown_event"));
      continue;
    }
    out.push(...observeEvent(TELEMETRY_EVENTS[name]!, name, props ?? {}));
  }
  for (const { vital, value, form } of batch.vitals ?? []) {
    if (vital === "CLS") out.push(value > CLS_MAX ? dropped("bad_vital") : { kind: "vital_cls", value, attributes: { form } });
    else out.push(value > TELEMETRY_VALUE_MAX ? dropped("bad_vital") : { kind: "vital_duration", value, attributes: { vital, form } });
  }
  return out;
}

interface AppInstruments {
  provider: MeterProvider;
  events: Counter;
  timing: Histogram;
  vitalDuration: Histogram;
  vitalCls: Histogram;
  dropped: Counter;
}
let cache: AppInstruments | undefined;

/** Re-created when the global provider changes, as `metrics.ts`'s are (the OTel API has no proxy meter). */
function instruments(): AppInstruments {
  const provider = metrics.getMeterProvider();
  if (cache?.provider !== provider) {
    const meter = provider.getMeter(METER_NAME);
    cache = {
      provider,
      events: meter.createCounter(INSTRUMENTS.appEvents, { description: "App events, by event and its fixed labels" }),
      timing: meter.createHistogram(INSTRUMENTS.appEventTiming, { description: "App event timings", unit: "ms" }),
      vitalDuration: meter.createHistogram(INSTRUMENTS.appWebVitalDuration, { description: "LCP and INP per visit", unit: "ms" }),
      vitalCls: meter.createHistogram(INSTRUMENTS.appWebVitalCls, { description: "CLS per visit", unit: "1" }),
      dropped: meter.createCounter(INSTRUMENTS.appDropped, { description: "Telemetry items the table refused" }),
    };
  }
  return cache;
}

/** Spec 13.2 — records a parsed batch. Never throws for a batch the schema accepted. */
export function recordBatch(batch: TelemetryBatch): void {
  const i = instruments();
  for (const o of observeBatch(batch)) {
    switch (o.kind) {
      case "event":
        i.events.add(1, o.attributes);
        break;
      case "timing":
        i.timing.record(o.value, o.attributes);
        break;
      case "vital_duration":
        i.vitalDuration.record(o.value, o.attributes);
        break;
      case "vital_cls":
        i.vitalCls.record(o.value, o.attributes);
        break;
      case "dropped":
        i.dropped.add(1, o.attributes);
        break;
    }
  }
}

/**
 * Spec 13.2 AC4 — a batch the route refused (failed the schema, not JSON, too large) is counted once,
 * with only its reason: the route logs nothing at `info` and is in no HTTP metric, so this is the one
 * trace a client sending bad batches leaves.
 */
export function recordRefusedBatch(): void {
  instruments().dropped.add(1, { reason: "bad_batch" });
}
