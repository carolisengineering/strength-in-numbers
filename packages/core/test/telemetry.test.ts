import { describe, expect, it } from "vitest";
import {
  FORM_FACTORS,
  SCREENS,
  TELEMETRY_EVENTS,
  TRAINING_PROPS,
  telemetryBatchSchema,
} from "../src/index.js";

const NAMES = [
  "workout_started",
  "workout_conflict",
  "workout_finish_elsewhere",
  "workout_finished",
  "workout_finish_queued",
  "workout_finish_failed",
  "workout_discarded",
  "workout_retimed",
  "workout_edit_opened",
  "workout_edit_refused",
  "workout_edit",
  "finish_blocked",
  "exercise_added",
  "exercise_removed",
  "exercise_moved",
  "exercise_picked",
  "exercise_sectioned",
  "set_logged",
  "set_edited",
  "set_deleted",
  "set_sync_delayed",
  "set_sync_failed",
  "section_added",
  "section_edited",
  "section_removed",
  "section_timer_set",
  "section_result_logged",
  "custom_exercise_created",
  "custom_exercise_forked",
  "custom_exercise_updated",
  "custom_exercise_deleted",
  "catalog_reset",
  "profile_saved",
  "screen_shown",
];

const rules = Object.entries(TELEMETRY_EVENTS);

describe("13.2 AC1 — the event table", () => {
  it("holds exactly the 33 app events and screen_shown", () => {
    expect(Object.keys(TELEMETRY_EVENTS).sort()).toEqual([...NAMES].sort());
  });

  it("names histogram labels only among its own labels, at most two", () => {
    for (const [name, rule] of rules) {
      const labels = Object.keys(rule.labels ?? {});
      for (const key of rule.histogramLabels ?? []) expect(labels, name).toContain(key);
      expect((rule.histogramLabels ?? []).length, name).toBeLessThanOrEqual(2);
      if (rule.histogramLabels !== undefined) expect(rule.timing, name).toBeDefined();
    }
  });

  it("times exactly five properties", () => {
    const timed = rules.filter(([, r]) => r.timing !== undefined).map(([n, r]) => `${n}.${r.timing}`);
    expect(timed.sort()).toEqual(
      [
        "set_logged.msToLog",
        "set_sync_delayed.ms",
        "exercise_picked.msSinceOpen",
        "workout_finished.waitedMs",
        "screen_shown.ms",
      ].sort(),
    );
  });

  it("classes a status only on the two failures, blocked only on the finish", () => {
    const withStatus = rules.filter(([, r]) => r.status !== undefined).map(([n, r]) => [n, r.status?.zero]);
    expect(Object.fromEntries(withStatus)).toEqual({ set_sync_failed: "none", workout_finish_failed: "blocked" });
  });

  it("labels screen_shown by the six screens and the form factor", () => {
    expect(TELEMETRY_EVENTS.screen_shown?.labels?.screen).toEqual(SCREENS);
    expect(TELEMETRY_EVENTS.screen_shown?.labels?.form).toEqual(FORM_FACTORS);
    expect(SCREENS).toEqual(["workouts", "active-session", "history", "finished-workout", "routines", "exercise"]);
    expect(TELEMETRY_EVENTS.screen_shown?.histogramLabels).toEqual(["screen", "form"]);
  });

  it("gives every label a non-empty list of distinct values, never 'other'", () => {
    for (const [name, rule] of rules) {
      for (const [key, values] of Object.entries(rule.labels ?? {})) {
        expect(values.length, `${name}.${key}`).toBeGreaterThan(0);
        expect(new Set(values).size, `${name}.${key}`).toBe(values.length);
        expect(values, `${name}.${key}`).not.toContain("other");
      }
    }
  });

  it("places the known properties of a few events as the code sends them", () => {
    expect(TELEMETRY_EVENTS.set_logged?.labels).toMatchObject({ setType: ["warmup", "working", "drop", "failure"], edited: [true, false] });
    expect(TELEMETRY_EVENTS.set_logged?.histogramLabels).toEqual(["modality"]);
    expect(TELEMETRY_EVENTS.workout_finished?.labels).toEqual({
      endedEarly: [true, false],
      hadPlannedDuration: [true, false],
      queued: [true, false],
      viaReplay: [true, false],
    });
    expect(TELEMETRY_EVENTS.workout_finished?.histogramLabels).toEqual(["queued"]);
    expect(TELEMETRY_EVENTS.workout_retimed?.labels?.changed).toEqual(["start", "duration", "both"]);
    expect(TELEMETRY_EVENTS.catalog_reset?.labels?.reason).toEqual(["corrupt", "410", "422"]);
  });
});

describe("13.2 AC2 — no training data in the table", () => {
  it("never labels or times a training quantity", () => {
    for (const [name, rule] of rules) {
      const used = [...Object.keys(rule.labels ?? {}), ...(rule.histogramLabels ?? []), ...(rule.timing ? [rule.timing] : [])];
      for (const prop of TRAINING_PROPS) expect(used, name).not.toContain(prop);
    }
  });

  it("drops each training quantity where the code sends it", () => {
    const dropped = Object.fromEntries(rules.filter(([, r]) => r.dropped !== undefined).map(([n, r]) => [n, r.dropped]));
    expect(dropped).toEqual({
      workout_finished: ["exerciseCount", "setCount", "durationMin", "unloggedPlannedSets"],
      workout_discarded: ["setCount"],
      workout_retimed: ["daysBack"],
      finish_blocked: ["incompleteCount"],
      exercise_removed: ["setCount"],
      section_removed: ["exerciseCount"],
      custom_exercise_deleted: ["routineCount"],
    });
    const everyDropped = new Set(Object.values(dropped).flat());
    for (const prop of TRAINING_PROPS) expect(everyDropped).toContain(prop);
  });
});

const parses = (body: unknown) => telemetryBatchSchema.safeParse(body).success;
const event = (n: number) => Array.from({ length: n }, () => ({ name: "set_edited" }));
const vital = (n: number) => Array.from({ length: n }, () => ({ vital: "INP", value: 120, form: "phone" }));

describe("13.2 AC3 — the batch schema", () => {
  it("accepts an empty batch, the spec's example and 50 items", () => {
    expect(parses({})).toBe(true);
    expect(parses({ events: [] })).toBe(true);
    expect(
      parses({
        events: [{ name: "set_logged", props: { modality: "weight_reps", setType: "working", edited: false, msToLog: 4120 } }],
        vitals: [{ vital: "INP", value: 168, form: "phone" }],
      }),
    ).toBe(true);
    expect(parses({ events: event(30), vitals: vital(20) })).toBe(true);
  });

  it("refuses more than 50 items in all", () => {
    expect(parses({ events: event(25), vitals: vital(26) })).toBe(false);
  });

  it("refuses names, keys and values outside the bounds", () => {
    expect(parses({ events: [{ name: "Set-Logged" }] })).toBe(false);
    expect(parses({ events: [{ name: "a".repeat(65) }] })).toBe(false);
    const props13 = Object.fromEntries(Array.from({ length: 13 }, (_, i) => [`k${"abcdefghijklm"[i]}`, 1]));
    expect(parses({ events: [{ name: "x", props: props13 }] })).toBe(false);
    expect(parses({ events: [{ name: "x", props: { a_b: 1 } }] })).toBe(false);
    expect(parses({ events: [{ name: "x", props: { ["a".repeat(33)]: 1 } }] })).toBe(false);
    expect(parses({ events: [{ name: "x", props: { kind: "a".repeat(65) } }] })).toBe(false);
    expect(parses({ events: [{ name: "x", props: { ms: Number.NaN } }] })).toBe(false);
    expect(parses({ events: [{ name: "x", props: { ms: Number.POSITIVE_INFINITY } }] })).toBe(false);
    expect(parses({ events: [{ name: "x", props: { kind: { a: 1 } } }] })).toBe(false);
  });

  it("refuses vitals outside the bounds and unknown keys", () => {
    expect(parses({ vitals: [{ vital: "FID", value: 1, form: "phone" }] })).toBe(false);
    expect(parses({ vitals: [{ vital: "LCP", value: -1, form: "phone" }] })).toBe(false);
    expect(parses({ vitals: [{ vital: "LCP", value: 600_001, form: "phone" }] })).toBe(false);
    expect(parses({ vitals: [{ vital: "LCP", value: 1, form: "tablet" }] })).toBe(false);
    expect(parses({ events: [], extra: 1 })).toBe(false);
  });
});
