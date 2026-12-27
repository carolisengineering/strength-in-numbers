import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { metrics } from "@opentelemetry/api";
import { MeterProvider } from "@opentelemetry/sdk-metrics";
import { recordBatch } from "../../../src/telemetry/app-events.js";
import { INSTRUMENTS, METER_NAME } from "../../../src/telemetry/metrics.js";
import {
  APP_TIMING_BUCKETS_MS,
  METRIC_NAMES,
  WEB_VITAL_CLS_BUCKETS,
  WEB_VITAL_DURATION_BUCKETS_MS,
  appEventAttributeKeys,
  appTimingAttributeKeys,
  buildViews,
} from "../../../src/telemetry/views.js";
import { TestMetricReader, counterTotal, metricPoints } from "../../helpers/telemetry.js";

const boundaries = (value: unknown) => (value as { buckets: { boundaries: number[] } }).buckets.boundaries;

describe("13.2 AC10 — the app instruments export through their Views", () => {
  let reader: TestMetricReader;
  let provider: MeterProvider;
  beforeEach(() => {
    reader = new TestMetricReader();
    provider = new MeterProvider({ readers: [reader], views: buildViews() });
    metrics.setGlobalMeterProvider(provider);
  });
  afterEach(async () => {
    await provider.shutdown();
    metrics.disable();
  });

  it("counts an event, times it with its buckets, and records Web Vitals and drops", async () => {
    recordBatch({
      events: [
        { name: "set_logged", props: { modality: "weight_reps", setType: "warmup", edited: false, msToLog: 4120 } },
        { name: "nope" },
      ],
      vitals: [
        { vital: "INP", value: 168, form: "phone" },
        { vital: "CLS", value: 0.08, form: "desktop" },
      ],
    });
    const events = await metricPoints(reader, METRIC_NAMES.appEvents);
    expect(events).toEqual([
      { attributes: { event: "set_logged", modality: "weight_reps", set_type: "warmup", edited: false }, value: 1 },
    ]);
    const [timing] = await metricPoints(reader, METRIC_NAMES.appEventTiming);
    expect(timing!.attributes).toEqual({ event: "set_logged", modality: "weight_reps" });
    expect(boundaries(timing!.value)).toEqual(APP_TIMING_BUCKETS_MS);
    const [inp] = await metricPoints(reader, METRIC_NAMES.appWebVitalDuration);
    expect(inp!.attributes).toEqual({ vital: "INP", form: "phone" });
    expect(boundaries(inp!.value)).toEqual(WEB_VITAL_DURATION_BUCKETS_MS);
    const [cls] = await metricPoints(reader, METRIC_NAMES.appWebVitalCls);
    expect(cls!.attributes).toEqual({ form: "desktop" });
    expect(boundaries(cls!.value)).toEqual(WEB_VITAL_CLS_BUCKETS);
    expect(counterTotal(await metricPoints(reader, METRIC_NAMES.appDropped), { reason: "unknown_event" })).toBe(1);
  });

  it("strips an attribute a View doesn't list", async () => {
    provider.getMeter(METER_NAME).createCounter(INSTRUMENTS.appEvents).add(1, { event: "profile_saved", user_id: "u-1" });
    provider.getMeter(METER_NAME).createHistogram(INSTRUMENTS.appWebVitalCls).record(0.1, { form: "phone", url: "/x" });
    expect((await metricPoints(reader, METRIC_NAMES.appEvents)).map((p) => p.attributes)).toEqual([{ event: "profile_saved" }]);
    expect((await metricPoints(reader, METRIC_NAMES.appWebVitalCls)).map((p) => p.attributes)).toEqual([{ form: "phone" }]);
  });
});

describe("13.2 AC10 — each app View keeps exactly its attributes, under its name", () => {
  it("lists the names and attribute keys the spec names", () => {
    const views = buildViews();
    const byInstrument = (name: string) => views.find((v) => v.instrumentName === name);
    expect(byInstrument(INSTRUMENTS.appEvents)?.name).toBe("sin_app_events");
    expect(byInstrument(INSTRUMENTS.appEventTiming)?.name).toBe("sin_app_event_timing_milliseconds");
    expect(byInstrument(INSTRUMENTS.appWebVitalDuration)?.name).toBe("sin_app_web_vital_duration_milliseconds");
    expect(byInstrument(INSTRUMENTS.appWebVitalCls)?.name).toBe("sin_app_web_vital_cls");
    expect(byInstrument(INSTRUMENTS.appDropped)?.name).toBe("sin_app_dropped");
    expect(appTimingAttributeKeys()).toEqual(["event", "form", "modality", "queued", "screen", "source"]);
    expect(appEventAttributeKeys()).toEqual(
      expect.arrayContaining(["event", "status_class", "modality", "set_type", "from_routine", "via_undo", "screen", "form"]),
    );
  });
});

describe("13.2 AC18 — off is a no-op", () => {
  it("records into the no-op provider without throwing", () => {
    metrics.disable();
    expect(() =>
      recordBatch({ events: [{ name: "set_logged", props: { msToLog: 10 } }], vitals: [{ vital: "LCP", value: 1, form: "phone" }] }),
    ).not.toThrow();
  });
});
