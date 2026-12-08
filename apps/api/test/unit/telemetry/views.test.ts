import { readFileSync } from "node:fs";
import ts from "typescript";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { metrics } from "@opentelemetry/api";
import { MeterProvider } from "@opentelemetry/sdk-metrics";
import { buildViews, METRIC_NAMES } from "../../../src/telemetry/views.js";
import {
  INSTRUMENTS,
  recordSetLogged,
  recordWorkoutFinished,
  recordWorkoutStarted,
  registerProcessStartTime,
} from "../../../src/telemetry/metrics.js";
import { TestMetricReader, metricPoints, counterTotal } from "../../helpers/telemetry.js";
import { API_ROOT, rel, srcFiles } from "../helpers/ts-program.js";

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

describe("AC8 — metric attribute allowlist", () => {
  it("strips attributes not listed for the HTTP duration histogram", async () => {
    const h = provider.getMeter("@opentelemetry/instrumentation-http").createHistogram("http.server.request.duration", { unit: "s" });
    h.record(0.05, {
      "http.request.method": "GET",
      "http.route": "/v1/workouts/:id",
      "http.response.status_code": 200,
      "url.path": "/v1/workouts/0190",
      "client.address": "203.0.113.9",
    });
    const points = await metricPoints(reader, METRIC_NAMES.httpDuration);
    expect(points).toHaveLength(1);
    expect(points[0]!.attributes).toEqual({
      "http.request.method": "GET",
      "http.route": "/v1/workouts/:id",
      "http.response.status_code": 200,
    });
  });

  it("drops instruments that have no View", async () => {
    provider.getMeter("x").createCounter("some.new.upstream.metric").add(1, { "user.id": "u" });
    const { resourceMetrics } = await reader.collect();
    const names = resourceMetrics.scopeMetrics.flatMap((s) => s.metrics.map((m) => m.descriptor.name));
    expect(names).not.toContain("some.new.upstream.metric");
  });
});

describe("Spec 13.0 §6.4 — business counters", () => {
  it("count with only the modality attribute", async () => {
    recordWorkoutStarted();
    recordWorkoutStarted();
    recordWorkoutFinished();
    recordSetLogged("weight_reps");
    expect(counterTotal(await metricPoints(reader, METRIC_NAMES.workoutsStarted))).toBe(2);
    expect(counterTotal(await metricPoints(reader, METRIC_NAMES.workoutsFinished))).toBe(1);
    const sets = await metricPoints(reader, METRIC_NAMES.setsLogged);
    expect(sets.map((p) => p.attributes)).toEqual([{ modality: "weight_reps" }]);
  });

  it("05.3 AC20 — a calories set carries modality: calories (a bounded enum, no allowlist change)", async () => {
    recordSetLogged("calories");
    const sets = await metricPoints(reader, METRIC_NAMES.setsLogged);
    expect(sets.map((p) => p.attributes)).toEqual([{ modality: "calories" }]);
  });

  it("re-bind to a newly registered global MeterProvider (no stale no-op instruments)", async () => {
    await provider.shutdown();
    metrics.disable();
    const reader2 = new TestMetricReader();
    const provider2 = new MeterProvider({ readers: [reader2], views: buildViews() });
    metrics.setGlobalMeterProvider(provider2);
    recordWorkoutStarted();
    expect(counterTotal(await metricPoints(reader2, METRIC_NAMES.workoutsStarted))).toBe(1);
    await provider2.shutdown();
    provider = new MeterProvider(); // keep afterEach's shutdown happy
  });

  it("registerProcessStartTime reports a constant gauge", async () => {
    registerProcessStartTime(provider.getMeter("sin-api"), 1_700_000_000);
    const points = await metricPoints(reader, METRIC_NAMES.processStart);
    expect(points).toEqual([{ attributes: {}, value: 1_700_000_000 }]);
  });
});

describe("Spec 13.3 AC9 — runtime-pressure Views keep only their attribute", () => {
  it("the CPU counter exports only cpu.mode", async () => {
    provider
      .getMeter("sin-api")
      .createObservableCounter("sin.process.cpu.time", { unit: "s" })
      .addCallback((r) => r.observe(1, { "cpu.mode": "user", pid: 1 }));
    expect(await metricPoints(reader, METRIC_NAMES.processCpu)).toEqual([{ attributes: { "cpu.mode": "user" }, value: 1 }]);
  });

  it("the throttling counter exports no attributes", async () => {
    provider
      .getMeter("sin-api")
      .createObservableCounter("sin.container.cpu.throttled", { unit: "s" })
      .addCallback((r) => r.observe(2, { "container.id": "abc" }));
    expect(await metricPoints(reader, METRIC_NAMES.cpuThrottled)).toEqual([{ attributes: {}, value: 2 }]);
  });
});

describe("Spec 13.3 AC9 — pool Views keep only their attribute", () => {
  it("the connections gauge exports only state", async () => {
    provider
      .getMeter("sin-api")
      .createObservableGauge("sin.db.pool.connections")
      .addCallback((r) => r.observe(3, { state: "busy", host: "x" }));
    expect(await metricPoints(reader, METRIC_NAMES.dbPoolConnections)).toEqual([{ attributes: { state: "busy" }, value: 3 }]);
  });

  it("the other pool instruments export no attributes", async () => {
    const m = provider.getMeter("sin-api");
    m.createObservableGauge("sin.db.pool.waiting").addCallback((r) => r.observe(1, { host: "x" }));
    m.createObservableGauge("sin.db.pool.limit").addCallback((r) => r.observe(8, { host: "x" }));
    m.createObservableCounter("sin.db.pool.wait", { unit: "s" }).addCallback((r) => r.observe(0.5, { host: "x" }));
    m.createObservableCounter("sin.db.pool.waits").addCallback((r) => r.observe(4, { host: "x" }));
    expect(await metricPoints(reader, METRIC_NAMES.dbPoolWaiting)).toEqual([{ attributes: {}, value: 1 }]);
    expect(await metricPoints(reader, METRIC_NAMES.dbPoolLimit)).toEqual([{ attributes: {}, value: 8 }]);
    expect(await metricPoints(reader, METRIC_NAMES.dbPoolWaitSeconds)).toEqual([{ attributes: {}, value: 0.5 }]);
    expect(await metricPoints(reader, METRIC_NAMES.dbPoolWaits)).toEqual([{ attributes: {}, value: 4 }]);
  });
});

/** Refactor PR 4 — the sin.* instruments are named once; each must have a `keep` View, or it would export nothing. */
describe("INSTRUMENTS — every sin.* instrument is kept", () => {
  it("has a keep View (a renamed stream) for every instrument name in the table", () => {
    const kept = new Map(buildViews().filter((v) => v.instrumentName !== "*").map((v) => [v.instrumentName, v.name]));
    for (const name of Object.values(INSTRUMENTS)) expect(kept.get(name), name).toMatch(/^sin_/);
    expect(Object.values(INSTRUMENTS)).toHaveLength(11);
  });
});

/**
 * Minor 880: the keep-View test above proves every `INSTRUMENTS` name is kept, but not that a create call reads it. A
 * literal name (or a constant outside the table) would make an instrument with no `keep` View, which exports nothing.
 * Syntax only: every `meter.create*` call in `src` must name its instrument as `INSTRUMENTS.<key>`.
 */
const CREATE_INSTRUMENT = /^create(Counter|UpDownCounter|Histogram|Gauge|ObservableGauge|ObservableCounter|ObservableUpDownCounter)$/;

function instrumentNames(sf: ts.SourceFile): { issues: string[]; keys: string[] } {
  const issues: string[] = [];
  const keys: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && CREATE_INSTRUMENT.test(node.expression.name.text)) {
      const name = node.arguments[0];
      if (name !== undefined && ts.isPropertyAccessExpression(name) && ts.isIdentifier(name.expression) && name.expression.text === "INSTRUMENTS" && Object.hasOwn(INSTRUMENTS, name.name.text)) {
        keys.push(name.name.text);
      } else {
        const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
        issues.push(`${rel(sf.fileName)}:${line} ${node.getText(sf).slice(0, 60)}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return { issues, keys };
}

const parse = (file: string, text: string) => ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);

describe("minor 880 — every instrument is created from INSTRUMENTS", () => {
  it("minor 880: a create call with a literal name, or a name outside INSTRUMENTS, is flagged", () => {
    const found = instrumentNames(
      parse(
        `${API_ROOT}src/telemetry/fixture.ts`,
        'const NAME = "sin.other";\nmeter.createCounter("sin.new.thing");\nmeter.createHistogram(NAME);\nmeter.createGauge(INSTRUMENTS.nope);\nmeter\n  .createCounter(INSTRUMENTS.setsLogged);\n',
      ),
    );
    expect(found.issues).toEqual([
      'src/telemetry/fixture.ts:2 meter.createCounter("sin.new.thing")',
      "src/telemetry/fixture.ts:3 meter.createHistogram(NAME)",
      "src/telemetry/fixture.ts:4 meter.createGauge(INSTRUMENTS.nope)",
    ]);
    expect(found.keys).toEqual(["setsLogged"]);
  });

  it("Review Focus 5: a sin.* string that isn't an instrument name is not flagged", () => {
    const appRole = `${API_ROOT}src/db/app-role.ts`;
    expect(instrumentNames(parse(appRole, readFileSync(appRole, "utf8")))).toEqual({ issues: [], keys: [] });
    expect(instrumentNames(parse(`${API_ROOT}src/fixture.ts`, 'span.setAttribute("sin.request_id", id);\n'))).toEqual({ issues: [], keys: [] });
  });

  it("minor 880: every create call in src names an INSTRUMENTS key, and every key is created", () => {
    const issues: string[] = [];
    const keys = new Set<string>();
    for (const file of srcFiles()) {
      const found = instrumentNames(parse(file, readFileSync(file, "utf8")));
      issues.push(...found.issues);
      for (const k of found.keys) keys.add(k);
    }
    expect(issues).toEqual([]);
    expect([...keys].sort()).toEqual(Object.keys(INSTRUMENTS).sort());
  });
});
