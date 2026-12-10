import type { WorkoutRoutinePlan } from "@sin/core";
import { describe, expect, it } from "vitest";

import { draftFromWorkout } from "./draftFromWorkout";
import { freeRoutineName } from "../freeName";

const freeName = (name: string, taken: readonly string[]) => freeRoutineName(name, taken).name;

/** A draft row or section without its client-only key. */
const keyless = <T extends { key: string }>(row: T): Omit<T, "key"> => {
  const copy: Partial<T> = { ...row };
  delete copy.key;
  return copy as Omit<T, "key">;
};

const plan = (over: Partial<WorkoutRoutinePlan> = {}): WorkoutRoutinePlan => ({
  name: "Leg day",
  notes: "Cue",
  sections: [{ name: "Main", notes: null, timer: { format: "time_cap", capSeconds: 600 } }],
  items: [
    {
      exerciseId: "e1",
      section: null,
      supersetGroup: null,
      notes: "Brace",
      targetRpe: 8,
      restSeconds: 90,
      rows: [
        { setType: "warmup", repsLow: 10, repsHigh: 10, weight: 45, weightUnit: "lb" },
        { setType: "working", repsLow: 8, repsHigh: 8, weight: 40, weightUnit: "kg" },
      ],
    },
    { exerciseId: "e2", section: 0, supersetGroup: null, notes: null, targetRpe: null, restSeconds: null, rows: [] },
  ],
  notices: [],
  supersetsAdjusted: false,
  ...over,
});

describe("10.9 AC3 — the draft keeps each row's type, reps, weight and unit", () => {
  const draft = draftFromWorkout(plan());

  it("puts an item with sets in plan mode with its rows", () => {
    expect(draft.items[0]!.plan?.map(keyless)).toEqual(plan().items[0]!.rows);
    expect(new Set(draft.items[0]!.plan!.map((r) => r.key)).size).toBe(2);
  });

  it("derives the item's targets from the rows", () => {
    expect(draft.items[0]).toMatchObject({ targetSets: 2, targetRepsLow: 8, targetRepsHigh: 10, weight: null, weightUnit: null });
  });

  it("leaves an item with no sets on an empty quick line", () => {
    expect(draft.items[1]).toMatchObject({ plan: null, targetSets: null, targetRepsLow: null, targetRepsHigh: null });
  });

  it("carries the name, note, sections and the unsaved mark", () => {
    expect(draft).toMatchObject({ name: "Leg day", notes: "Cue", dirty: true, unlinkNotice: false });
    expect(draft.sections.map(keyless)).toEqual([{ name: "Main", notes: "", timer: { format: "time_cap", capSeconds: 600 } }]);
    expect(draft.items.map((i) => i.sectionKey)).toEqual([null, draft.sections[0]!.key]);
  });
});

describe("10.9 AC11 — rest, RPE and the adjusted notice reach the draft", () => {
  it("keeps rest and RPE on the item", () => {
    expect(draftFromWorkout(plan()).items[0]).toMatchObject({ targetRpe: 8, restSeconds: 90, notes: "Brace" });
  });

  it("follows supersetsAdjusted", () => {
    expect(draftFromWorkout(plan()).adjusted).toBe(false);
    expect(draftFromWorkout(plan({ supersetsAdjusted: true })).adjusted).toBe(true);
  });
});

describe("10.9 AC7 — a name another routine has is made free", () => {
  it("leaves a free name alone", () => {
    expect(freeName("Leg day", ["Push A"])).toBe("Leg day");
  });

  it("adds (2), then (3), comparing trimmed and without case", () => {
    expect(freeName("Leg day", [" leg DAY "])).toBe("Leg day (2)");
    expect(freeName("Leg day", ["Leg day", "leg day (2)"])).toBe("Leg day (3)");
  });

  it("a taken name ending in (n) counts on instead of adding another (#450)", () => {
    expect(freeName("Push Day (2)", ["Push Day (2)"])).toBe("Push Day (3)");
    expect(freeName("Push Day (2)", ["push day (2)", "Push Day (3)"])).toBe("Push Day (4)");
    expect(freeName("Push Day (2)", ["Push Day (2)", "Push Day"])).toBe("Push Day (3)");
    expect(freeName("Push Day (5)", ["Push Day (5)"])).toBe("Push Day (2)");
  });

  it("keeps a free numbered name, and strips only a bare number at the end (#450)", () => {
    expect(freeName("Push Day (2)", [])).toBe("Push Day (2)");
    expect(freeName("Leg Day (Heavy)", ["Leg Day (Heavy)"])).toBe("Leg Day (Heavy) (2)");
    expect(freeName("Day (2) extra", ["Day (2) extra"])).toBe("Day (2) extra (2)");
    expect(freeName("Day (2) (3)", ["Day (2) (3)"])).toBe("Day (2) (2)");
    expect(freeName("Day (2) (3)", ["Day (2) (3)", "Day (2) (2)"])).toBe("Day (2) (4)");
  });

  it("keeps a year or a program number of three or more digits (#450 review)", () => {
    expect(freeName("Smolov Jr (2025)", ["Smolov Jr (2025)"])).toBe("Smolov Jr (2025) (2)");
    expect(freeName("Wendler (531)", ["Wendler (531)"])).toBe("Wendler (531) (2)");
    expect(freeName("Week (12)", ["Week (12)"])).toBe("Week (2)");
  });

  it("cuts the name so the suffix fits in 80", () => {
    const long = "L".repeat(80);
    const free = freeName(long, [long]);
    expect(free).toBe(`${"L".repeat(76)} (2)`);
    expect(free).toHaveLength(80);
  });
});

describe("minors 1111, 1112 — freeRoutineName's whitespace", () => {
  it("minor 1111: a doubled space before (n) counts on from the base", () => {
    expect(freeName("Push Day  (2)", ["Push Day  (2)", "Push Day (2)"])).toBe("Push Day (3)");
  });

  it("Review Focus 3: with only itself taken, the single-space name is free", () => {
    expect(freeName("Push Day  (2)", ["Push Day  (2)"])).toBe("Push Day (2)");
  });

  it("minor 1112: outer spaces are trimmed on both paths", () => {
    expect(freeName(" Leg day ", [])).toBe("Leg day");
    expect(freeName(" Leg day ", ["Leg day"])).toBe("Leg day (2)");
    expect(freeName(" Push Day (2) ", ["Push Day (2)"])).toBe("Push Day (3)");
  });

  it("Review Focus 4: a bare (2) has no base and keeps it", () => {
    expect(freeName("(2)", ["(2)"])).toBe("(2) (2)");
  });
});

describe("10.9 AC7, minor 838 — the free name reports a cut", () => {
  it("minor 838: cut only when the name was shortened for its suffix", () => {
    expect(freeRoutineName("L".repeat(77), ["L".repeat(77)])).toEqual({ name: `${"L".repeat(76)} (2)`, cut: true });
    expect(freeRoutineName("L".repeat(76), ["L".repeat(76)])).toEqual({ name: `${"L".repeat(76)} (2)`, cut: false });
    expect(freeRoutineName("L".repeat(80), [])).toEqual({ name: "L".repeat(80), cut: false });
  });

  it("minor 1171: the numbered path reports a cut too", () => {
    const base = "L".repeat(76);
    const taken = [2, 3, 4, 5, 6, 7, 8, 9].map((n) => `${base} (${n})`);
    expect(freeRoutineName(`${base} (2)`, taken)).toEqual({ name: `${"L".repeat(75)} (10)`, cut: true });
  });
});
