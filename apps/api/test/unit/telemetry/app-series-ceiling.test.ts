import { describe, expect, it } from "vitest";
import { FORM_FACTORS, STATUS_CLASSES, TELEMETRY_EVENTS, type TelemetryEventRule } from "@sin/core";
import { DROP_REASONS, TELEMETRY_SERIES_CEILING } from "../../../src/telemetry/app-events.js";
import { APP_TIMING_BUCKETS_MS, WEB_VITAL_CLS_BUCKETS, WEB_VITAL_DURATION_BUCKETS_MS } from "../../../src/telemetry/views.js";

/** A histogram exports one series per bucket edge, plus +Inf, `_sum` and `_count`. */
const histogramSeries = (edges: readonly number[]) => edges.length + 3;
/** A label's worst case: every allowed value, `other`, and left out (a series without the attribute). */
const choices = (values: readonly unknown[]) => values.length + 2;
/** A status's worst case: each class, and left out. */
const statusChoices = STATUS_CLASSES.length + 1;

/** The worst-case number of series the app event counter and timing histogram can export for `table`. */
function eventSeries(table: Readonly<Record<string, TelemetryEventRule>>): number {
  let total = 0;
  for (const rule of Object.values(table)) {
    const labels = rule.labels ?? {};
    let counters = 1;
    for (const values of Object.values(labels)) counters *= choices(values);
    if (rule.status) counters *= statusChoices;
    total += counters;
    if (rule.timing) {
      let timings = 1;
      for (const key of rule.histogramLabels ?? []) timings *= choices(labels[key]!);
      total += timings * histogramSeries(APP_TIMING_BUCKETS_MS);
    }
  }
  return total;
}

/** The worst-case number of series the `sin.app.*` instruments can export. */
function worstCaseSeries(): number {
  let total = eventSeries(TELEMETRY_EVENTS);
  total += 2 * FORM_FACTORS.length * histogramSeries(WEB_VITAL_DURATION_BUCKETS_MS); // LCP, INP
  total += FORM_FACTORS.length * histogramSeries(WEB_VITAL_CLS_BUCKETS);
  total += DROP_REASONS.length; // sin.app.dropped
  return total;
}

describe("13.2 AC11 — the app series stay under the ceiling", () => {
  it("the worst case is at most 2,500 series, and the count reads the table", () => {
    const total = worstCaseSeries();
    expect(total).toBeGreaterThan(300);
    expect(total).toBeLessThanOrEqual(TELEMETRY_SERIES_CEILING);
    expect(TELEMETRY_SERIES_CEILING).toBe(2500);
  });

  it("a label left out is a series of its own, and so is a status left out", () => {
    // One event: a two-value label (x, y, other, left out) and a status (five classes, left out).
    expect(eventSeries({ e: { labels: { a: ["x", "y"] }, status: { zero: "none" } } })).toBe(4 * 6);
    // A timing split by that label: four series sets of buckets + 3, plus the counter's four.
    expect(eventSeries({ e: { labels: { a: ["x", "y"] }, timing: "ms", histogramLabels: ["a"] } })).toBe(
      4 + 4 * histogramSeries(APP_TIMING_BUCKETS_MS),
    );
  });

  it("each bucket list has at most 12 edges, strictly increasing", () => {
    for (const edges of [APP_TIMING_BUCKETS_MS, WEB_VITAL_DURATION_BUCKETS_MS, WEB_VITAL_CLS_BUCKETS]) {
      expect(edges.length).toBeLessThanOrEqual(12);
      expect(edges.every((e, i) => i === 0 || e > edges[i - 1]!)).toBe(true);
    }
  });
});
