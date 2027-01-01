import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import { METRIC_NAMES } from "../../src/telemetry/views.js";

/** Spec 13.0 AC14 — every ops/ file parses; dashboards/alerts only query names the API exports. */
const root = fileURLToPath(new URL("../../../../ops/", import.meta.url));
const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? walk(join(dir, f)) : [join(dir, f)]));
const files = walk(root);
const KNOWN = Object.values(METRIC_NAMES);
// Label names that share a metric prefix (the runtime Views keep them, views.ts).
const LABELS = new Set(["v8js_gc_type", "v8js_heap_space_name"]);
const metricNamesIn = (text: string) =>
  [...text.matchAll(/\b((?:http_server|nodejs|v8js|sin|k6)_[a-z0-9_]+)\b/g)]
    .map((m) => m[1]!)
    .filter((n) => !LABELS.has(n));
const base = (n: string) => n.replace(/_(bucket|count|sum|total)$/, "");
/**
 * Spec 16 AC26 — the names k6 2.3's Prometheus remote-write output gives the load test's metrics, with
 * `K6_PROMETHEUS_RW_TREND_STATS=p(95),max` (read from a real run, 2026-11-14). Only load-test.json may use them.
 */
const K6_NAMES = ["k6_vus", "k6_http_reqs_total", "k6_http_req_duration_p95", "k6_rate_limited_total"];
const LOAD_TEST = "grafana/dashboards/load-test.json";
const allowed = (file: string, n: string) =>
  (KNOWN as readonly string[]).includes(base(n)) || (file.endsWith(LOAD_TEST) && K6_NAMES.includes(n));

describe("AC14 — ops/ config parses", () => {
  it.each(files.filter((f) => f.endsWith(".json")))("%s is valid JSON", (f) => {
    expect(() => JSON.parse(readFileSync(f, "utf8"))).not.toThrow();
  });
  it.each(files.filter((f) => /\.ya?ml$/.test(f)))("%s is valid YAML", (f) => {
    expect(() => parseYaml(readFileSync(f, "utf8"))).not.toThrow();
  });
  it("dashboards and alerts query only exported metric names (k6's only in load-test.json, Spec 16 AC26)", () => {
    const used = files
      .filter((f) => f.includes("/grafana/dashboards/") || f.includes("/grafana/alerts/"))
      .flatMap((f) => metricNamesIn(readFileSync(f, "utf8")).map((n) => [f, n] as const));
    expect(used.length).toBeGreaterThan(0);
    for (const [f, n] of used) expect(allowed(f, n), `${n} in ${f}`).toBe(true);
  });
  it("every alert rule treats no data as OK (§6.8)", () => {
    const doc = parseYaml(readFileSync(join(root, "grafana/alerts/api.yaml"), "utf8")) as {
      groups: { rules: { uid: string; noDataState: string }[] }[];
    };
    const rules = doc.groups.flatMap((g) => g.rules);
    expect(rules.map((r) => r.uid).sort()).toEqual(["api-event-loop-blocked", "api-high-error-rate", "api-slow"]);
    for (const r of rules) expect(r.noDataState, r.uid).toBe("OK");
  });
});

describe("Spec 16 AC26 — the Load test dashboard", () => {
  const text = readFileSync(join(root, LOAD_TEST), "utf8");
  const dashboard = JSON.parse(text) as {
    uid: string;
    templating: { list: { name: string; type: string; query?: string; includeAll?: boolean }[] };
    panels: { type: string; title: string; targets?: { expr: string }[] }[];
    annotations: { list: { name: string; expr?: string; target?: { type?: string; tags?: string[]; matchAny?: boolean } }[] };
  };
  const exprs = dashboard.panels.flatMap((p) => (p.targets ?? []).map((t) => t.expr));
  const queries = [...exprs, ...dashboard.annotations.list.flatMap((a) => (a.expr ? [a.expr] : []))];
  /** Every API metric the dashboard reads, with its `{…}` when it has one. */
  const apiSelectors = queries.flatMap((q) =>
    [...q.matchAll(/\b(?:http_server|nodejs|v8js|sin)_\w+(?:\{[^}]*\})?/g)].map((m) => m[0]),
  );

  it("puts k6's load next to the server's own health and Spec 13.3's CPU and pool", () => {
    const used = new Set(metricNamesIn(text));
    for (const name of K6_NAMES) expect(used, name).toContain(name);
    for (const name of [METRIC_NAMES.processCpu, METRIC_NAMES.dbPoolConnections, METRIC_NAMES.dbPoolWaiting]) {
      expect(new Set([...used].map(base)), name).toContain(name);
    }
    for (const name of ["http_server_request_duration_seconds", "nodejs_eventloop_delay_p99_seconds", "v8js_memory_heap_used_bytes"]) {
      expect(new Set([...used].map(base)), name).toContain(name);
    }
  });

  it("draws set-save p95 against a 2 s line, from answered saves in the measured part of each step", () => {
    expect(exprs).toContain('max by (step) (k6_http_req_duration_p95{name="set_save", phase="measure", status=~"2..", target="$target"})');
    expect(exprs).toContain("vector(2)");
  });

  // Final review (16B): k6's per-series rate is one route's ratio; the tool pools a step's requests
  // (`countsAsServerError`: status 0 or 5xx), so the panel does too, from the cumulative request counter.
  // /code-review (16B): with no 5xx series the numerator is empty, so a clean step must still draw 0, not "No data".
  it("draws each step's 5xx share pooled over every request, as the tool judges it, and 0 for a clean step", () => {
    expect(exprs).toContain(
      '(sum by (step) (k6_http_reqs_total{phase="measure", status=~"5..|0", target="$target"}) or 0 * sum by (step) (k6_http_reqs_total{phase="measure", target="$target"})) / sum by (step) (k6_http_reqs_total{phase="measure", target="$target"})',
    );
    expect(exprs.join("\n")).not.toContain("k6_server_errors_rate");
  });

  it("every rate() window is $__rate_interval, and it has the datasource and target variables", () => {
    const windows = [...text.matchAll(/(?:rate|increase)\([^[]*\[([^\]]+)\]/g)].map((m) => m[1]);
    expect(windows.length).toBeGreaterThan(0);
    for (const w of windows) expect(w).toBe("$__rate_interval");
    expect(dashboard.templating.list.map((v) => v.name)).toEqual(["datasource", "target"]);
    expect(dashboard.uid).toBe("sin-load-test");
  });

  it("minor 592 — has a target variable defaulting to staging", () => {
    const target = dashboard.templating.list.find((v) => v.name === "target");
    expect(target).toMatchObject({ type: "custom", query: "staging,prod,local", current: { value: "staging" } });
    expect(target?.includeAll).toBeFalsy();
  });

  it("minor 592 — every k6 query is filtered by the chosen target", () => {
    const selectors = exprs.flatMap((e) => [...e.matchAll(/k6_\w+(\{[^}]*\})?/g)].map((m) => m[0]));
    expect(selectors.length).toBeGreaterThan(0);
    for (const sel of selectors) expect(sel).toContain('target="$target"');
  });

  it("#363 — every API query, the Restarts marker included, is filtered by the chosen target", () => {
    expect(apiSelectors.some((s) => s.startsWith("sin_process_start_time_seconds"))).toBe(true);
    for (const s of apiSelectors) expect(s).toContain('deployment_environment="$target"');
  });

  it("#363 — the filter joins a selector's own labels", () => {
    expect(apiSelectors).toContain('sin_db_pool_connections{state="busy", deployment_environment="$target"}');
    expect(apiSelectors).toContain(
      'http_server_request_duration_seconds_count{http_response_status_code=~"5..", deployment_environment="$target"}',
    );
  });

  it("#363 — the CPU limit line is the target's own: 0.1 on staging, 1 on prod, none for local", () => {
    expect(exprs).toContain(
      'sum((label_replace(vector(0.1), "target", "staging", "", "") or label_replace(vector(1), "target", "prod", "", "")) * on(target) label_replace(vector(1), "target", "$target", "", ""))',
    );
    expect(text).not.toContain("cpu_limit");
  });

  // The API's Prometheus exporter puts resource attributes only on `target_info`, so the scrape adds the label.
  it("#363 — local Prometheus labels the API's metrics as the local target", () => {
    const doc = parseYaml(readFileSync(join(root, "prometheus/prometheus.yml"), "utf8")) as {
      scrape_configs: { job_name: string; static_configs: { labels?: Record<string, string> }[] }[];
    };
    const api = doc.scrape_configs.find((s) => s.job_name === "si-api")!;
    expect(api.static_configs.length).toBeGreaterThan(0);
    for (const c of api.static_configs) expect(c.labels).toEqual({ deployment_environment: "local" });
  });

  // The tool tags every run's annotation with its target (`annotate.ts`), so the band can follow the Target picked.
  it("minor 611 — the Load test runs band shows only the chosen target's runs", () => {
    const band = dashboard.annotations.list.find((a) => a.name === "Load test runs");
    expect(band?.target).toMatchObject({ type: "tags", tags: ["loadtest", "$target"], matchAny: false });
  });
});

describe("Spec 16 AC25 — every dashboard shows the load-test runs", () => {
  it.each(files.filter((f) => f.includes("/grafana/dashboards/") && f.endsWith(".json")))("%s has the loadtest annotation", (f) => {
    const doc = JSON.parse(readFileSync(f, "utf8")) as {
      annotations?: { list: { name: string; datasource?: { uid?: string }; target?: { type?: string; tags?: string[] } }[] };
    };
    expect(doc.annotations?.list).toContainEqual(
      expect.objectContaining({
        name: "Load test runs",
        datasource: { type: "grafana", uid: "-- Grafana --" },
        // Minor 611: the Load test dashboard's band also matches its Target; the others show every run.
        target: expect.objectContaining({ type: "tags", tags: f.endsWith(LOAD_TEST) ? ["loadtest", "$target"] : ["loadtest"] }),
      }),
    );
    // /code-review (16B): a repeated annotation query draws every run twice.
    const names = doc.annotations!.list.map((a) => a.name);
    expect(names).toEqual([...new Set(names)]);
  });
});

describe("Spec 13.3 AC12 — api-overview shows CPU and the DB pool", () => {
  const text = readFileSync(join(root, "grafana/dashboards/api-overview.json"), "utf8");
  const dashboard = JSON.parse(text) as { templating: { list: { name: string; type: string; query?: string }[] } };

  it("queries every Spec 13.3 metric", () => {
    const used = new Set(metricNamesIn(text).map(base));
    for (const name of [
      METRIC_NAMES.processCpu,
      METRIC_NAMES.cpuThrottled,
      METRIC_NAMES.dbPoolConnections,
      METRIC_NAMES.dbPoolWaiting,
      METRIC_NAMES.dbPoolLimit,
      METRIC_NAMES.dbPoolWaitSeconds,
      METRIC_NAMES.dbPoolWaits,
    ]) {
      expect(used, name).toContain(name);
    }
  });

  // Final review: staging pushes OTLP every 60 s, so a fixed [1m] window holds one sample and rate() shows no data;
  // $__rate_interval scales with the data source's interval, as every older panel here does.
  it("every rate() window is $__rate_interval", () => {
    const windows = [...text.matchAll(/rate\([^[]*\[([^\]]+)\]/g)].map((m) => m[1]);
    expect(windows.length).toBeGreaterThan(0);
    for (const w of windows) expect(w).toBe("$__rate_interval");
  });

  it("has a cpu_limit textbox defaulting to Render free's 0.1", () => {
    expect(dashboard.templating.list.find((v) => v.name === "cpu_limit")).toMatchObject({ type: "textbox", query: "0.1" });
  });
});

describe("13.2 AC29 — the usage and speed dashboard", () => {
  const APP = join(root, "grafana/dashboards/app.json");
  const read = () =>
    JSON.parse(readFileSync(APP, "utf8")) as {
      uid: string;
      title: string;
      templating: { list: unknown[] };
      panels: {
        title: string;
        description?: string;
        datasource?: { type: string; uid: string };
        targets?: { expr: string }[];
        fieldConfig?: { defaults?: { thresholds?: { steps: { value: number | null }[] } }; overrides?: unknown[] };
      }[];
    };
  const usage = JSON.parse(readFileSync(join(root, "grafana/dashboards/usage.json"), "utf8")) as { templating: { list: unknown[] } };

  it("is si-web's usage and speed, with usage.json's datasource variable", () => {
    const doc = read();
    expect(doc.title).toBe("si-web — usage and speed");
    expect(doc.uid).toBe("sin-app");
    expect(doc.templating.list).toEqual(usage.templating.list);
  });

  it("has the eight panels in order, each on the datasource variable", () => {
    const doc = read();
    expect(doc.panels.map((p) => p.title)).toEqual([
      "Events per hour",
      "Conflicts by kind",
      "Syncs delayed or failed",
      "Finishes queued or failed",
      "Screen shown p50 / p75 / p95 per screen",
      "Event timings at p50 / p75 / p95",
      "Web Vitals p75 per form",
      "Dropped items per reason",
    ]);
    for (const panel of doc.panels) expect(panel.datasource, panel.title).toEqual({ type: "prometheus", uid: "${datasource}" });
  });

  it("queries only the app metrics the API exports, with a suffix they have", () => {
    const text = readFileSync(APP, "utf8");
    const used = metricNamesIn(text);
    const app = [METRIC_NAMES.appEvents, METRIC_NAMES.appEventTiming, METRIC_NAMES.appWebVitalDuration, METRIC_NAMES.appWebVitalCls, METRIC_NAMES.appDropped];
    expect(used.length).toBeGreaterThan(0);
    for (const name of used) expect(app as readonly string[], name).toContain(base(name));
    for (const name of app) expect(used.map(base), name).toContain(name);
  });

  it("marks the Web Vitals thresholds (LCP 2500 ms, INP 200 ms, CLS 0.1) and says what Safari sends", () => {
    const vitals = read().panels[6]!;
    const values = JSON.stringify(vitals.fieldConfig);
    for (const threshold of [2500, 200, 0.1]) expect(values).toContain(`"value":${threshold}`);
    expect(vitals.description).toMatch(/Safari/);
    expect(vitals.description).toMatch(/26\.2/);
  });
});
