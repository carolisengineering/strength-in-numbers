import { describe, expect, it } from "vitest";
import { TELEMETRY_EVENTS, type TelemetryBatch } from "@sin/core";
import { observeBatch, toAttributeKey, type AppObservation } from "../../../src/telemetry/app-events.js";
import { appEventAttributeKeys, appTimingAttributeKeys } from "../../../src/telemetry/views.js";

const ev = (name: string, props?: Record<string, string | number | boolean>): TelemetryBatch => ({
  events: [props === undefined ? { name } : { name, props }],
});
const kinds = (obs: AppObservation[]) => obs.map((o) => o.kind);
const drops = (obs: AppObservation[]) => obs.flatMap((o) => (o.kind === "dropped" ? [o.attributes.reason] : []));
const eventAttrs = (obs: AppObservation[]) => obs.flatMap((o) => (o.kind === "event" ? [o.attributes] : []));

describe("13.2 AC5 — a known event counts with its labels", () => {
  it("records set_logged with snake_case labels and its timing by modality", () => {
    const obs = observeBatch(ev("set_logged", { modality: "weight_reps", setType: "warmup", edited: false, msToLog: 4120 }));
    expect(obs).toEqual([
      { kind: "event", attributes: { event: "set_logged", modality: "weight_reps", set_type: "warmup", edited: false } },
      { kind: "timing", value: 4120, attributes: { event: "set_logged", modality: "weight_reps" } },
    ]);
  });

  it("records a value outside the list as other", () => {
    const [count] = eventAttrs(observeBatch(ev("set_edited", { modality: "yoga" })));
    expect(count).toEqual({ event: "set_edited", modality: "other" });
  });

  it("counts a property the event doesn't know as a drop, and drops a training quantity silently", () => {
    expect(drops(observeBatch(ev("set_edited", { modality: "weight_reps", color: "red" })))).toEqual(["unknown_prop"]);
    const discarded = observeBatch(ev("workout_discarded", { phase: "active", setCount: 12 }));
    expect(discarded).toEqual([{ kind: "event", attributes: { event: "workout_discarded", phase: "active" } }]);
  });

  it("leaves out a label the event didn't send", () => {
    expect(eventAttrs(observeBatch(ev("workout_started", { resumed: true })))).toEqual([{ event: "workout_started", resumed: true }]);
  });
});

describe("13.2 AC6 — a status becomes its class", () => {
  it.each([
    [0, "none"],
    [404, "4xx"],
    [503, "5xx"],
    [302, "other"],
    ["500", "other"],
  ] as const)("set_sync_failed status %s is %s", (status, cls) => {
    expect(eventAttrs(observeBatch(ev("set_sync_failed", { status })))).toEqual([{ event: "set_sync_failed", status_class: cls }]);
  });

  it("a finish that failed with 0 was blocked", () => {
    expect(eventAttrs(observeBatch(ev("workout_finish_failed", { status: 0 })))).toEqual([
      { event: "workout_finish_failed", status_class: "blocked" },
    ]);
  });
});

describe("13.2 AC7 — a bad timing is dropped, the event still counts", () => {
  it.each([-1, 600_001, "4120"])("msToLog %s", (msToLog) => {
    const obs = observeBatch(ev("set_logged", { modality: "weight_reps", msToLog }));
    expect(kinds(obs)).toEqual(["event", "dropped"]);
    expect(drops(obs)).toEqual(["bad_timing"]);
  });

  it("ten minutes exactly records", () => {
    expect(kinds(observeBatch(ev("set_sync_delayed", { ms: 600_000 })))).toEqual(["event", "timing"]);
  });
});

describe("13.2 AC8 — an unknown event is only a drop", () => {
  it.each(["nope", "constructor", "toString", "__proto__", "hasOwnProperty"])("%s", (name) => {
    expect(observeBatch(ev(name))).toEqual([{ kind: "dropped", attributes: { reason: "unknown_event" } }]);
  });

  it("a property named like an Object method is unknown", () => {
    expect(drops(observeBatch(ev("profile_saved", { constructor: 1, toString: "x" })))).toEqual(["unknown_prop", "unknown_prop"]);
  });
});

describe("13.2 AC9 — Web Vitals", () => {
  it("records LCP and INP as durations, CLS on its own, and drops values past the bounds", () => {
    const obs = observeBatch({
      vitals: [
        { vital: "LCP", value: 2400, form: "phone" },
        { vital: "INP", value: 600_000, form: "desktop" },
        { vital: "CLS", value: 0.08, form: "desktop" },
        { vital: "CLS", value: 11, form: "phone" },
      ],
    });
    expect(obs).toEqual([
      { kind: "vital_duration", value: 2400, attributes: { vital: "LCP", form: "phone" } },
      { kind: "vital_duration", value: 600_000, attributes: { vital: "INP", form: "desktop" } },
      { kind: "vital_cls", value: 0.08, attributes: { form: "desktop" } },
      { kind: "dropped", attributes: { reason: "bad_vital" } },
    ]);
  });
});

describe("13.2 AC5, AC7, AC8 — a mixed batch counts what it can, in order", () => {
  it("a wrong-typed label is other; good, unknown and bad items each give their observation", () => {
    expect(eventAttrs(observeBatch(ev("set_logged", { edited: "true" })))).toEqual([{ event: "set_logged", edited: "other" }]);
    expect(eventAttrs(observeBatch(ev("exercise_added", { modality: 3 })))).toEqual([{ event: "exercise_added", modality: "other" }]);
    const obs = observeBatch({
      events: [{ name: "profile_saved" }, { name: "nope" }, { name: "set_sync_delayed", props: { ms: -5 } }],
      vitals: [{ vital: "INP", value: 90, form: "phone" }],
    });
    expect(kinds(obs)).toEqual(["event", "dropped", "event", "dropped", "vital_duration"]);
    expect(drops(obs)).toEqual(["unknown_event", "bad_timing"]);
  });
});

describe("13.2 AC15 — no attribute can name a person", () => {
  it("snake_cases property names", () => {
    expect(["fromRoutine", "msToLog", "kind", "setType"].map(toAttributeKey)).toEqual(["from_routine", "ms_to_log", "kind", "set_type"]);
  });

  it("every attribute every event can produce is in the Views' lists, and none looks like an id", () => {
    const events = Object.entries(TELEMETRY_EVENTS).map(([name, rule]) => {
      const props: Record<string, string | number | boolean> = {};
      for (const [key, values] of Object.entries(rule.labels ?? {})) props[key] = values[0]!;
      if (rule.status) props.status = 500;
      if (rule.timing) props[rule.timing] = 100;
      return { name, props };
    });
    const obs = observeBatch({ events: events.slice(0, 50) });
    const allowed = new Set([...appEventAttributeKeys(), ...appTimingAttributeKeys(), "vital", "form", "reason"]);
    const keys = new Set(obs.flatMap((o) => Object.keys(o.attributes)));
    expect([...keys].filter((k) => !allowed.has(k))).toEqual([]);
    expect([...keys].filter((k) => /id$|_id|user|request|path|url/i.test(k))).toEqual([]);
  });
});

describe("13.2 AC5 — no label can overwrite an event's own attribute (minor 1368)", () => {
  /** The attribute keys `observeEvent` writes itself; a label mapped onto one would merge different events' series. */
  const OWN_ATTRIBUTES = new Set(["event", "status_class"]);
  type Rules = Readonly<Record<string, { readonly labels?: Readonly<Record<string, readonly unknown[]>>; readonly histogramLabels?: readonly string[] }>>;
  const clashes = (events: Rules) =>
    Object.entries(events).flatMap(([name, rule]) =>
      [...Object.keys(rule.labels ?? {}), ...(rule.histogramLabels ?? [])]
        .filter((key) => OWN_ATTRIBUTES.has(toAttributeKey(key)))
        .map((key) => `${name}.${key}`),
    );

  it("catches a label named event or statusClass", () => {
    expect(clashes({ made_up: { labels: { event: ["a"], statusClass: ["4xx"], kind: ["x"] }, histogramLabels: ["event"] } })).toEqual([
      "made_up.event",
      "made_up.statusClass",
      "made_up.event",
    ]);
  });

  it("the table has none", () => {
    expect(clashes(TELEMETRY_EVENTS)).toEqual([]);
  });
});
