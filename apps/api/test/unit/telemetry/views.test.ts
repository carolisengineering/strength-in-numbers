import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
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
import { API_ROOT, parseTs, placeOf, srcFiles } from "../helpers/ts-program.js";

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
    // 11 from Specs 13.0 / 13.3, plus Spec 13.2's five `sin.app.*`.
    expect(Object.values(INSTRUMENTS)).toHaveLength(16);
  });
});

/**
 * Minor 880: the keep-View test above proves every `INSTRUMENTS` name is kept, but not that a create call reads it. A
 * literal name (or a constant outside the table) would make an instrument with no `keep` View, which exports nothing.
 * Syntax only, and every mention counts, not only every call (minor 1203): a name like `createCounter` in `src`, as an
 * identifier or a string, must be the method of a direct call that names its instrument as `INSTRUMENTS.<key>`. So an
 * index by string, a destructured method and a bound one are all flagged. `INSTRUMENTS` must be the table itself: the
 * one declared at the top of `telemetry/metrics.ts`, or its unrenamed import. Limit: a method name built at run time.
 */
const CREATE_INSTRUMENT = /^create(Counter|UpDownCounter|Histogram|Gauge|ObservableGauge|ObservableCounter|ObservableUpDownCounter)$/;

/** Whether `name` declares something called `INSTRUMENTS` that isn't the table: a variable, a parameter, an import… */
function shadowsInstruments(sf: ts.SourceFile, name: ts.Identifier): boolean {
  const declared = name.parent;
  if (name.text !== "INSTRUMENTS") return false;
  if (ts.isImportSpecifier(declared)) {
    const from = declared.parent.parent.parent.moduleSpecifier;
    const isTable = ts.isStringLiteral(from) && from.text.startsWith(".") && resolve(dirname(sf.fileName), from.text) === `${API_ROOT}src/telemetry/metrics.js`;
    return declared.name === name && (declared.propertyName !== undefined || !isTable);
  }
  if (ts.isVariableDeclaration(declared) && declared.name === name) {
    const topLevel = ts.isVariableStatement(declared.parent.parent) && ts.isSourceFile(declared.parent.parent.parent);
    return !(topLevel && sf.fileName === `${API_ROOT}src/telemetry/metrics.ts`);
  }
  return (
    (ts.isParameter(declared) ||
      ts.isBindingElement(declared) ||
      ts.isImportClause(declared) ||
      ts.isNamespaceImport(declared) ||
      ts.isFunctionDeclaration(declared) ||
      ts.isClassDeclaration(declared) ||
      ts.isEnumDeclaration(declared)) &&
    declared.name === name
  );
}

function instrumentNames(sf: ts.SourceFile): { issues: string[]; keys: string[] } {
  const issues: string[] = [];
  const keys: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isIdentifier(node) && shadowsInstruments(sf, node)) issues.push(placeOf(sf, node.parent));
    if ((ts.isIdentifier(node) || ts.isStringLiteralLike(node)) && CREATE_INSTRUMENT.test(node.text)) {
      const method = node.parent;
      const call = ts.isPropertyAccessExpression(method) && method.name === node && ts.isCallExpression(method.parent) && method.parent.expression === method ? method.parent : undefined;
      const name = call?.arguments[0];
      if (name !== undefined && ts.isPropertyAccessExpression(name) && ts.isIdentifier(name.expression) && name.expression.text === "INSTRUMENTS" && Object.hasOwn(INSTRUMENTS, name.name.text)) {
        keys.push(name.name.text);
      } else {
        issues.push(placeOf(sf, call ?? method));
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return { issues, keys };
}

describe("minor 880 — every instrument is created from INSTRUMENTS", () => {
  it("minor 880: a create call with a literal name, or a name outside INSTRUMENTS, is flagged", () => {
    const found = instrumentNames(
      parseTs(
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

  const issuesOf = (text: string, file = "src/telemetry/fixture.ts") => instrumentNames(parseTs(`${API_ROOT}${file}`, text)).issues;

  it.each([
    ["a string index, even with a good key", 'meter["createCounter"](INSTRUMENTS.setsLogged);', 'meter["createCounter"]'],
    ["destructured", "const { createCounter } = meter;", "createCounter"],
    ["destructured and renamed", "const { createCounter: make } = meter;", "createCounter: make"],
    ["bound", "const make = meter.createCounter.bind(meter);", "meter.createCounter"],
    ["another INSTRUMENTS", 'const INSTRUMENTS = { x: "sin.x" };', 'INSTRUMENTS = { x: "sin.x" }'],
    ["another name imported as INSTRUMENTS", 'import { OTHER as INSTRUMENTS } from "./metrics.js";', "OTHER as INSTRUMENTS"],
    ["INSTRUMENTS imported from elsewhere", 'import { INSTRUMENTS } from "./other.js";', "INSTRUMENTS"],
    ["INSTRUMENTS imported from another metrics.js", 'import { INSTRUMENTS } from "../other/metrics.js";', "INSTRUMENTS"],
    ["a parameter named INSTRUMENTS", "function f(INSTRUMENTS: T) {}", "INSTRUMENTS: T"],
  ])("minor 1203: %s is flagged", (_how, line, source) => {
    expect(issuesOf(`\n${line}\n`)).toEqual([`src/telemetry/fixture.ts:2 ${source}`]);
  });

  it("minor 1203: the table's own import and declaration are not flagged, and a second declaration there is", () => {
    expect(issuesOf('import { INSTRUMENTS } from "./metrics.js";\nmeter.createCounter(INSTRUMENTS.setsLogged);\n')).toEqual([]);
    expect(issuesOf('import { INSTRUMENTS } from "../telemetry/metrics.js";\n', "src/db/fixture.ts")).toEqual([]);
    expect(issuesOf("export const INSTRUMENTS = {};\n", "src/telemetry/metrics.ts")).toEqual([]);
    expect(issuesOf("export const INSTRUMENTS = {};\nfunction f() {\n  const INSTRUMENTS = {};\n}\n", "src/telemetry/metrics.ts")).toEqual([
      "src/telemetry/metrics.ts:3 INSTRUMENTS = {}",
    ]);
  });

  it("Review Focus 5: a sin.* string that isn't an instrument name is not flagged", () => {
    const appRole = `${API_ROOT}src/db/app-role.ts`;
    expect(instrumentNames(parseTs(appRole, readFileSync(appRole, "utf8")))).toEqual({ issues: [], keys: [] });
    expect(instrumentNames(parseTs(`${API_ROOT}src/fixture.ts`, 'span.setAttribute("sin.request_id", id);\n'))).toEqual({ issues: [], keys: [] });
  });

  it("minor 880: every create call in src names an INSTRUMENTS key, and every key is created", () => {
    const issues: string[] = [];
    const keys = new Set<string>();
    for (const file of srcFiles()) {
      const found = instrumentNames(parseTs(file, readFileSync(file, "utf8")));
      issues.push(...found.issues);
      for (const k of found.keys) keys.add(k);
    }
    expect(issues).toEqual([]);
    expect([...keys].sort()).toEqual(Object.keys(INSTRUMENTS).sort());
  });
});
