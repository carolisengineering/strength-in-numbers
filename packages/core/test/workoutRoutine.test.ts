import { describe, expect, it } from "vitest";

import {
  routinePlanFromWorkout,
  type Modality,
  type ResolvedExercise,
  type SectionTimer,
  type SetType,
  type WeightUnit,
  type WorkoutDetail,
  type WorkoutRoutinePlan,
} from "../src/index.js";

/** Spec 10.9 — the pure mapping from a finished workout to a routine plan. */

let counter = 0;
const uuid = (): string => `00000000-0000-4000-8000-${String(++counter).padStart(12, "0")}`;
const AT = "2026-11-28T10:00:00.000Z";

interface SetSpec {
  type?: SetType;
  reps?: number | null;
  weight?: number | null;
  unit?: WeightUnit | null;
  durationS?: number | null;
}
interface ExerciseSpec {
  name: string;
  exerciseId?: string;
  modality?: Modality;
  section?: string | null;
  group?: number | null;
  notes?: string | null;
  rest?: number | null;
  rpe?: number | null;
  sets?: readonly SetSpec[];
}
interface SectionSpec {
  id: string;
  name: string;
  notes?: string | null;
  timer?: SectionTimer | null;
  position?: number;
}
interface WorkoutSpec {
  title?: string | null;
  routineName?: string | null;
  notes?: string | null;
  routineNotes?: string | null;
  sections?: readonly SectionSpec[];
  exercises: readonly ExerciseSpec[];
}

function workoutOf(spec: WorkoutSpec): WorkoutDetail {
  const workoutId = uuid();
  return {
    id: workoutId,
    title: spec.title ?? null,
    notes: spec.notes ?? null,
    startedAt: AT,
    endedAt: AT,
    localDate: "2026-11-28",
    tzOffsetMinutes: 0,
    clientGeneratedId: uuid(),
    source: "manual",
    createdAt: AT,
    updatedAt: AT,
    routineName: spec.routineName ?? null,
    plannedDurationSeconds: null,
    routineNotes: spec.routineNotes ?? null,
    routineIsOneOff: false,
    sections: (spec.sections ?? []).map((s, i) => ({
      id: s.id,
      position: s.position ?? i,
      name: s.name,
      notes: s.notes ?? null,
      addedInWorkout: false,
      timer: s.timer ?? null,
      result: null,
      roundTimes: [],
    })),
    exercises: spec.exercises.map((e, position) => {
      const id = uuid();
      return {
        id,
        workoutId,
        position,
        exerciseId: e.exerciseId ?? `ex-${e.name}`,
        exerciseNameSnapshot: e.name,
        modalitySnapshot: e.modality ?? "weight_reps",
        notes: e.notes ?? null,
        createdAt: AT,
        updatedAt: AT,
        targetSets: null,
        targetRepsLow: null,
        targetRepsHigh: null,
        targetRpe: e.rpe ?? null,
        restSeconds: e.rest ?? null,
        supersetGroup: e.group ?? null,
        plannedSets: [],
        sectionId: e.section ?? null,
        sets: (e.sets ?? []).map((s, i) => ({
          id: uuid(),
          workoutExerciseId: id,
          clientGeneratedId: null,
          setNumber: i + 1,
          setType: s.type ?? "working",
          reps: s.reps === undefined ? 5 : s.reps,
          weight: s.weight === undefined ? 100 : s.weight,
          weightUnit: s.unit === undefined ? "lb" : s.unit,
          weightKg: null,
          distance: null,
          distanceUnit: null,
          distanceM: null,
          durationS: s.durationS ?? null,
          calories: null,
          rpe: null,
          isComplete: true,
          completedAt: AT,
          createdAt: AT,
          updatedAt: AT,
        })),
      };
    }),
  } as unknown as WorkoutDetail;
}

const OPTIONS = { fallbackName: "Workout Nov 28", otherSectionName: "Other exercises" };

/** Every exercise resolves to itself with the type it was logged as, unless `override` says otherwise. */
function plan(
  spec: WorkoutSpec,
  override: (exerciseId: string) => ResolvedExercise | null | undefined = () => undefined,
): WorkoutRoutinePlan {
  const workout = workoutOf(spec);
  const logged = new Map(workout.exercises.map((e) => [e.exerciseId as string, e.modalitySnapshot]));
  const named = new Map(workout.exercises.map((e) => [e.exerciseId as string, e.exerciseNameSnapshot]));
  return routinePlanFromWorkout(
    workout,
    (id) => {
      const answer = override(id);
      return answer === undefined ? { id, modality: logged.get(id)!, name: named.get(id)! } : answer;
    },
    OPTIONS,
  );
}

const ids = (p: WorkoutRoutinePlan) => p.items.map((i) => i.exerciseId);
const codes = (p: WorkoutRoutinePlan) => p.notices.map((n) => n.code);
const notice = (p: WorkoutRoutinePlan, code: string) => p.notices.find((n) => n.code === code);

describe("10.9 AC2 — order, sections, supersets and notes match the workout", () => {
  const timer: SectionTimer = { format: "time_cap", capSeconds: 600 };
  const p = plan({
    sections: [
      { id: "s1", name: "Strength", notes: "Heavy", timer },
      { id: "s2", name: "Finisher" },
    ],
    exercises: [
      { name: "A", section: "s1", notes: "Brace" },
      { name: "B", section: "s1", group: 3 },
      { name: "C", section: "s1", group: 3 },
      { name: "D", section: "s2" },
    ],
  });

  it("keeps the items in order, in their sections", () => {
    expect(ids(p)).toEqual(["ex-A", "ex-B", "ex-C", "ex-D"]);
    expect(p.items.map((i) => i.section)).toEqual([0, 0, 0, 1]);
  });

  it("carries each section's name, note and timer", () => {
    expect(p.sections).toEqual([
      { name: "Strength", notes: "Heavy", timer },
      { name: "Finisher", notes: null },
    ]);
  });

  it("renumbers the superset to 1 and reports nothing adjusted", () => {
    expect(p.items.map((i) => i.supersetGroup)).toEqual([null, 1, 1, null]);
    expect(p.supersetsAdjusted).toBe(false);
  });

  it("carries the exercise's note", () => {
    expect(p.items[0]!.notes).toBe("Brace");
    expect(p.items[1]!.notes).toBeNull();
  });

  it("emits no notice for a workout inside every limit", () => {
    expect(p.notices).toEqual([]);
  });
});

describe("10.9 AC3 — one planned row per logged set", () => {
  it("keeps each set's type, exact reps and weight in the logged unit", () => {
    const p = plan({
      exercises: [
        {
          name: "Bench",
          sets: [
            { type: "warmup", reps: 10, weight: 45, unit: "lb" },
            { type: "working", reps: 8, weight: 95, unit: "lb" },
            { type: "drop", reps: 6, weight: 40, unit: "kg" },
          ],
        },
      ],
    });
    expect(p.items[0]!.rows).toEqual([
      { setType: "warmup", repsLow: 10, repsHigh: 10, weight: 45, weightUnit: "lb" },
      { setType: "working", repsLow: 8, repsHigh: 8, weight: 95, weightUnit: "lb" },
      { setType: "drop", repsLow: 6, repsHigh: 6, weight: 40, weightUnit: "kg" },
    ]);
  });
});

describe("10.9 AC4 — time, distance and calorie exercises keep their set count", () => {
  it("gives a duration exercise rows of type only", () => {
    const sets = [1, 2, 3].map(() => ({ reps: null, weight: null, unit: null, durationS: 60 }));
    const p = plan({ exercises: [{ name: "Plank", modality: "duration", sets }] });
    expect(p.items[0]!.rows).toEqual([1, 2, 3].map(() => ({ setType: "working", repsLow: null, repsHigh: null, weight: null, weightUnit: null })));
  });

  it("keeps the weight of a weighted hold", () => {
    const p = plan({ exercises: [{ name: "Carry hold", modality: "weight_duration", sets: [{ reps: null, weight: 24, unit: "kg", durationS: 30 }] }] });
    expect(p.items[0]!.rows).toEqual([{ setType: "working", repsLow: null, repsHigh: null, weight: 24, weightUnit: "kg" }]);
  });
});

describe("10.9 AC5 — over the limits, the extra is left out or cut with one notice per kind", () => {
  it("keeps the first 30 exercises", () => {
    const p = plan({ exercises: Array.from({ length: 32 }, (_, i) => ({ name: `E${i}` })) });
    expect(p.items).toHaveLength(30);
    expect(ids(p)[29]).toBe("ex-E29");
    expect(notice(p, "items-left-out")).toEqual({ code: "items-left-out", count: 2 });
  });

  it("keeps the first 20 sets and names the exercise", () => {
    const p = plan({ exercises: [{ name: "Curl", sets: Array.from({ length: 22 }, () => ({})) }] });
    expect(p.items[0]!.rows).toHaveLength(20);
    expect(notice(p, "sets-cut")).toEqual({ code: "sets-cut", names: ["Curl"] });
  });

  it("cuts a long title to 80", () => {
    const p = plan({ title: "T".repeat(90), exercises: [{ name: "A" }] });
    expect(p.name).toBe("T".repeat(80));
    expect(codes(p)).toEqual(["name-cut"]);
  });

  it("cuts item, section and routine notes with an ellipsis", () => {
    const p = plan({
      notes: "n".repeat(2100),
      sections: [{ id: "s1", name: "S".repeat(50), notes: "s".repeat(2100) }],
      exercises: [{ name: "A", section: "s1", notes: "i".repeat(600) }],
    });
    expect(p.notes).toHaveLength(2000);
    expect(p.notes!.endsWith("…")).toBe(true);
    expect(p.sections[0]!.name).toBe("S".repeat(40));
    expect(p.sections[0]!.notes).toHaveLength(2000);
    expect(p.items[0]!.notes).toHaveLength(500);
    expect(p.items[0]!.notes!.endsWith("…")).toBe(true);
    expect(p.notices).toEqual([
      { code: "section-name-cut", count: 1 },
      { code: "section-note-cut", count: 1 },
      { code: "routine-note-cut" },
      { code: "item-note-cut", count: 1 },
    ]);
  });
});

describe("10.9 AC6 — exercises missing from the catalog, newest copies, and no sets", () => {
  it("leaves out an exercise that no longer resolves and names it", () => {
    const p = plan({ exercises: [{ name: "A" }, { name: "B" }, { name: "B" }, { name: "C" }] }, (id) => (id === "ex-B" ? null : undefined));
    expect(ids(p)).toEqual(["ex-A", "ex-C"]);
    expect(p.notices).toEqual([{ code: "exercises-left-out", names: ["B"] }]);
  });

  it("uses the id the resolver answers (the newest copy)", () => {
    const p = plan({ exercises: [{ name: "A" }] }, () => ({ id: "fork-of-A", modality: "weight_reps", name: "A (mine)" }));
    expect(ids(p)).toEqual(["fork-of-A"]);
  });

  it("keeps an exercise with no sets, with no plan", () => {
    const p = plan({ exercises: [{ name: "A", sets: [] }] });
    expect(p.items[0]!.rows).toEqual([]);
  });

  it("still answers a plan when every exercise is missing", () => {
    const p = plan({ notes: "Felt good", sections: [{ id: "s1", name: "Main" }], exercises: [{ name: "A", section: "s1" }] }, () => null);
    expect(p.items).toEqual([]);
    expect(p.sections).toEqual([{ name: "Main", notes: null }]);
    expect(p.notes).toBe("Felt good");
    expect(codes(p)).toEqual(["exercises-left-out"]);
  });
});

describe("10.9 AC7 — the name is the title, else the fallback", () => {
  it("uses the title", () => {
    expect(plan({ title: "  Saturday push ", exercises: [] }).name).toBe("Saturday push");
  });
  it("uses the fallback with no title", () => {
    expect(plan({ title: null, exercises: [] }).name).toBe("Workout Nov 28");
  });
  it("uses the fallback for a blank title", () => {
    expect(plan({ title: "  ", exercises: [] }).name).toBe("Workout Nov 28");
  });
  it("with no title, uses the name of the routine the workout was started from (what History shows)", () => {
    expect(plan({ title: null, routineName: " Push Day ", exercises: [] }).name).toBe("Push Day");
    expect(plan({ title: "  ", routineName: "Push Day", exercises: [] }).name).toBe("Push Day");
  });
  it("the workout's own title wins over the routine's name", () => {
    expect(plan({ title: "Saturday push", routineName: "Push Day", exercises: [] }).name).toBe("Saturday push");
  });
  it("a blank routine name is no name", () => {
    expect(plan({ title: null, routineName: "  ", exercises: [] }).name).toBe("Workout Nov 28");
  });
});

describe("10.9 AC10 — loose runs after or between sections become Other exercises sections", () => {
  it("wraps each run in place and leaves the top loose", () => {
    const p = plan({
      sections: [
        { id: "s1", name: "S1" },
        { id: "s2", name: "S2" },
      ],
      exercises: [{ name: "X" }, { name: "A", section: "s1" }, { name: "Y" }, { name: "B", section: "s2" }, { name: "Z" }, { name: "W" }],
    });
    expect(p.sections.map((s) => s.name)).toEqual(["S1", "Other exercises", "S2", "Other exercises"]);
    expect(ids(p)).toEqual(["ex-X", "ex-A", "ex-Y", "ex-B", "ex-Z", "ex-W"]);
    expect(p.items.map((i) => i.section)).toEqual([null, 0, 1, 2, 3, 3]);
    expect(p.sections[1]).toEqual({ name: "Other exercises", notes: null });
    expect(p.notices).toEqual([]);
  });

  it("counts them toward the 8-section limit", () => {
    const sections = Array.from({ length: 7 }, (_, i) => ({ id: `s${i}`, name: `S${i}` }));
    const p = plan({
      sections,
      exercises: [
        { name: "A0", section: "s0" },
        { name: "L1" },
        ...[1, 2, 3, 4, 5, 6].map((i) => ({ name: `A${i}`, section: `s${i}` })),
        { name: "L2" },
      ],
    });
    expect(p.sections).toHaveLength(8);
    expect(p.sections.map((s) => s.name)).toEqual(["S0", "Other exercises", "S1", "S2", "S3", "S4", "S5", "S6"]);
    expect(ids(p)).not.toContain("ex-L2");
    expect(notice(p, "sections-left-out")).toEqual({ code: "sections-left-out", count: 1, names: ["Other exercises"] });
  });
});

describe("10.9 AC11 — a routine-started workout", () => {
  it("joins the routine's note and the workout's notes", () => {
    expect(plan({ routineNotes: "Cue", notes: "Felt good", exercises: [] }).notes).toBe("Cue\n\nFelt good");
    expect(plan({ routineNotes: "Cue", exercises: [] }).notes).toBe("Cue");
    expect(plan({ notes: "Felt good", exercises: [] }).notes).toBe("Felt good");
    expect(plan({ exercises: [] }).notes).toBeNull();
  });

  it("carries rest and RPE targets, and drops out-of-range ones", () => {
    const p = plan({
      exercises: [
        { name: "A", rest: 90, rpe: 8 },
        { name: "B", rest: 1200, rpe: 5 },
        { name: "C", rest: 0, rpe: 8.3 },
      ],
    });
    expect(p.items.map((i) => [i.restSeconds, i.targetRpe])).toEqual([
      [90, 8],
      [null, null],
      [0, null],
    ]);
  });

  it("reports a superset split by a left-out member", () => {
    const p = plan({ exercises: [{ name: "A", group: 2 }, { name: "B", group: 2 }, { name: "C", group: 2 }] }, (id) => (id === "ex-B" ? null : undefined));
    expect(p.items.map((i) => i.supersetGroup)).toEqual([1, 1]);
    expect(p.supersetsAdjusted).toBe(true);
  });

  it("reports a superset left with one member", () => {
    const p = plan({ exercises: [{ name: "A", group: 2 }, { name: "B", group: 2 }] }, (id) => (id === "ex-B" ? null : undefined));
    expect(p.items.map((i) => i.supersetGroup)).toEqual([null]);
    expect(p.supersetsAdjusted).toBe(true);
  });

  it("never links across a section boundary", () => {
    const p = plan({
      sections: [{ id: "s1", name: "S1" }],
      exercises: [
        { name: "A", group: 1 },
        { name: "B", group: 1, section: "s1" },
        { name: "C", group: 1, section: "s1" },
      ],
    });
    expect(p.items.map((i) => i.supersetGroup)).toEqual([null, 1, 1]);
    expect(p.supersetsAdjusted).toBe(false);
  });

  it("splits a superset of more than 8 and reports it", () => {
    const p = plan({ exercises: Array.from({ length: 10 }, (_, i) => ({ name: `E${i}`, group: 4 })) });
    expect(p.items.map((i) => i.supersetGroup)).toEqual([1, 1, 1, 1, 1, 1, 1, 1, 2, 2]);
    expect(p.supersetsAdjusted).toBe(true);
    expect(codes(p)).not.toContain("superset-split");
  });

  it("reports nothing for supersets that are already runs", () => {
    const p = plan({ exercises: [{ name: "A", group: 7 }, { name: "B", group: 7 }, { name: "C" }, { name: "D", group: 2 }, { name: "E", group: 2 }] });
    expect(p.items.map((i) => i.supersetGroup)).toEqual([1, 1, null, 2, 2]);
    expect(p.supersetsAdjusted).toBe(false);
  });

  it("never links two exercises the workout did not draw as a superset, when the one between them is left out", () => {
    const p = plan({ exercises: [{ name: "A", group: 1 }, { name: "X" }, { name: "B", group: 1 }] }, (id) => (id === "ex-X" ? null : undefined));
    expect(ids(p)).toEqual(["ex-A", "ex-B"]);
    expect(p.items.map((i) => i.supersetGroup)).toEqual([null, null]);
    expect(p.supersetsAdjusted).toBe(false);
  });

  it("never links across a section that was left out", () => {
    const sections = Array.from({ length: 9 }, (_, i) => ({ id: `s${i}`, name: `S${i}` }));
    const p = plan({
      sections,
      exercises: [
        ...[0, 1, 2, 3, 4, 5, 6].map((i) => ({ name: `E${i}`, section: `s${i}` })),
        { name: "A", section: "s7", group: 5 },
        { name: "X", section: "s8" },
        { name: "B", section: "s7", group: 5 },
      ],
    });
    expect(ids(p).slice(-2)).toEqual(["ex-A", "ex-B"]);
    expect(p.items.slice(-2).map((i) => i.supersetGroup)).toEqual([null, null]);
  });

  it("keeps a drawn superset whose middle member is left out", () => {
    const p = plan({ exercises: [{ name: "A", group: 1 }, { name: "B", group: 1 }, { name: "C", group: 1 }, { name: "D" }] }, (id) => (id === "ex-B" ? null : undefined));
    expect(p.items.map((i) => i.supersetGroup)).toEqual([1, 1, null]);
    expect(p.supersetsAdjusted).toBe(true);
  });

  it("does not report a stored group on a lone exercise (Spec D7)", () => {
    const p = plan({ exercises: [{ name: "A", group: 3 }, { name: "B" }] });
    expect(p.items.map((i) => i.supersetGroup)).toEqual([null, null]);
    expect(p.supersetsAdjusted).toBe(false);
  });
});

describe("10.9 §6.1 — section order and refused measures", () => {
  it("minor 842 (#417): a section the workout drew in two pieces becomes one section; the loose run between follows it, unlinked, and a line says so", () => {
    const p = plan({
      sections: [{ id: "sA", name: "A" }],
      exercises: [
        { name: "a1", section: "sA", group: 2 },
        { name: "y" },
        { name: "a2", section: "sA", group: 2 },
      ],
    });
    expect(p.sections.map((s) => s.name)).toEqual(["A", "Other exercises"]);
    expect(ids(p)).toEqual(["ex-a1", "ex-a2", "ex-y"]);
    expect(p.items.map((i) => i.supersetGroup)).toEqual([null, null, null]);
    expect(p.supersetsAdjusted).toBe(false);
    expect(p.notices).toEqual([{ code: "section-joined", names: ["A"] }]);
  });

  it("leaves reps empty at 0 and over 100", () => {
    const p = plan({ exercises: [{ name: "A", sets: [{ reps: 0 }, { reps: 101 }, { reps: 100 }] }] });
    expect(p.items[0]!.rows.map((r) => [r.repsLow, r.repsHigh])).toEqual([
      [null, null],
      [null, null],
      [100, 100],
    ]);
  });

  it("drops reps and weight the resolved type refuses", () => {
    const p = plan({ exercises: [{ name: "A", sets: [{ reps: 8, weight: 50, unit: "kg" }] }] }, (id) => ({ id, modality: "duration", name: "A" }));
    expect(p.items[0]!.rows).toEqual([{ setType: "working", repsLow: null, repsHigh: null, weight: null, weightUnit: null }]);
    const q = plan({ exercises: [{ name: "A", sets: [{ reps: 8, weight: 50, unit: "kg" }] }] }, (id) => ({ id, modality: "bodyweight_reps", name: "A" }));
    expect(q.items[0]!.rows).toEqual([{ setType: "working", repsLow: 8, repsHigh: 8, weight: null, weightUnit: null }]);
  });

  it("puts exercises-left-out first, then the import's order", () => {
    const p = plan(
      { title: "T".repeat(90), exercises: [{ name: "Gone" }, ...Array.from({ length: 31 }, (_, i) => ({ name: `E${i}` }))] },
      (id) => (id === "ex-Gone" ? null : undefined),
    );
    expect(codes(p)).toEqual(["exercises-left-out", "name-cut", "items-left-out"]);
  });
});

const names = (p: WorkoutRoutinePlan) => p.sections.map((s) => s.name);

describe("10.9 §6.1, minor 839 (#416) — an empty section keeps its place", () => {
  it("minor 839: an empty section follows the section before it by position", () => {
    const p = plan({
      sections: [
        { id: "sA", name: "A" },
        { id: "sEmpty", name: "Empty" },
        { id: "sB", name: "B" },
      ],
      exercises: [
        { name: "a1", section: "sA" },
        { name: "b1", section: "sB" },
      ],
    });
    expect(names(p)).toEqual(["A", "Empty", "B"]);
    expect(p.items.map((i) => i.section)).toEqual([0, 2]);
  });

  it("Review Focus 1: sections done out of order — the empty one follows the one before it by position (the owner's rule, not the screen's)", () => {
    const p = plan({
      sections: [
        { id: "sA", name: "A" },
        { id: "sEmpty", name: "Empty" },
        { id: "sB", name: "B" },
      ],
      exercises: [
        { name: "b1", section: "sB" },
        { name: "a1", section: "sA" },
      ],
    });
    expect(names(p)).toEqual(["B", "A", "Empty"]);
    expect(ids(p)).toEqual(["ex-b1", "ex-a1"]);
    expect(p.items.map((i) => i.section)).toEqual([0, 1]);
  });

  it("minor 839: an empty section at the lowest position comes first, after the loose top", () => {
    const p = plan({
      sections: [
        { id: "sEmpty", name: "Empty" },
        { id: "sA", name: "A" },
      ],
      exercises: [{ name: "x" }, { name: "a1", section: "sA" }],
    });
    expect(names(p)).toEqual(["Empty", "A"]);
    expect(p.items.map((i) => i.section)).toEqual([null, 1]);
  });

  it("minor 839: two empty sections keep their order, before the Other exercises run after the section before them", () => {
    const p = plan({
      sections: [
        { id: "sA", name: "A" },
        { id: "sE1", name: "E1" },
        { id: "sE2", name: "E2" },
      ],
      exercises: [{ name: "a1", section: "sA" }, { name: "y" }],
    });
    expect(names(p)).toEqual(["A", "E1", "E2", "Other exercises"]);
    expect(p.items.map((i) => i.section)).toEqual([0, 3]);
  });

  it("minor 839: a section whose exercises were all left out keeps its place", () => {
    const p = plan(
      {
        sections: [
          { id: "sA", name: "A" },
          { id: "sG", name: "G" },
          { id: "sB", name: "B" },
        ],
        exercises: [
          { name: "a1", section: "sA" },
          { name: "g1", section: "sG" },
          { name: "b1", section: "sB" },
        ],
      },
      (id) => (id === "ex-g1" ? null : undefined),
    );
    expect(names(p)).toEqual(["A", "G", "B"]);
  });
});

describe("10.9 AC5, minor 839 — over 8 sections, empty ones leave first", () => {
  const sectionsOf = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `s${i}`, name: `S${i}` }));
  const usedExcept = (n: number, empty: number) =>
    Array.from({ length: n }, (_, i) => i)
      .filter((i) => i !== empty)
      .map((i) => ({ name: `E${i}`, section: `s${i}` }));

  it("Review Focus 5: nine used and one empty in the middle — the empty one and the ninth used leave, named in routine order", () => {
    const p = plan({ sections: sectionsOf(10), exercises: usedExcept(10, 3) });
    expect(names(p)).toEqual(["S0", "S1", "S2", "S4", "S5", "S6", "S7", "S8"]);
    // minor 1167
    expect(notice(p, "sections-left-out")).toEqual({ code: "sections-left-out", count: 2, names: ["S9"], emptyNames: ["S3"] });
    expect(ids(p)).not.toContain("ex-E9");
  });

  it("minor 839: eight used and one empty in the middle — only the empty one leaves", () => {
    const p = plan({ sections: sectionsOf(9), exercises: usedExcept(9, 3) });
    expect(names(p)).toEqual(["S0", "S1", "S2", "S4", "S5", "S6", "S7", "S8"]);
    // minor 1167
    expect(notice(p, "sections-left-out")).toEqual({ code: "sections-left-out", count: 1, names: [], emptyNames: ["S3"] });
  });
});

describe("10.9 §5, minor 842 (#417) — a section done in two parts", () => {
  it("minor 842: split by another section, it is named once, by the name the routine shows", () => {
    const p = plan({
      sections: [
        { id: "sA", name: "A".repeat(45) },
        { id: "sB", name: "B" },
      ],
      exercises: [
        { name: "a1", section: "sA" },
        { name: "b1", section: "sB" },
        { name: "a2", section: "sA" },
        { name: "b2", section: "sB" },
        { name: "a3", section: "sA" },
      ],
    });
    expect(notice(p, "section-joined")).toEqual({ code: "section-joined", names: ["A".repeat(40), "B"] });
  });

  it("Review Focus 2: an exercise left out between two pieces joins nothing", () => {
    const p = plan(
      {
        sections: [{ id: "sA", name: "A" }],
        exercises: [{ name: "a1", section: "sA" }, { name: "x" }, { name: "a2", section: "sA" }],
      },
      (id) => (id === "ex-x" ? null : undefined),
    );
    expect(codes(p)).toEqual(["exercises-left-out"]);
  });

  it("minor 842: a joined section that is left out over 8 is not named", () => {
    const p = plan({
      sections: Array.from({ length: 9 }, (_, i) => ({ id: `s${i}`, name: `S${i}` })),
      exercises: [
        ...Array.from({ length: 8 }, (_, i) => ({ name: `E${i}`, section: `s${i}` })),
        { name: "X1", section: "s8" },
        { name: "F", section: "s7" },
        { name: "X2", section: "s8" },
      ],
    });
    expect(notice(p, "section-joined")).toEqual({ code: "section-joined", names: ["S7"] });
  });

  it("minor 842: section-joined comes after exercises-left-out and before Spec 10.4's order", () => {
    const p = plan(
      {
        title: "T".repeat(90),
        sections: [{ id: "sA", name: "A" }],
        exercises: [{ name: "Gone" }, { name: "a1", section: "sA" }, { name: "y" }, { name: "a2", section: "sA" }],
      },
      (id) => (id === "ex-Gone" ? null : undefined),
    );
    expect(codes(p)).toEqual(["exercises-left-out", "section-joined", "name-cut"]);
  });
});

describe("10.9 AC5, minor 840 — sets cut names the copy the editor shows", () => {
  const sets22 = (n: number) => Array.from({ length: n }, () => ({}));

  it("minor 840: the newest copy's name", () => {
    const p = plan({ exercises: [{ name: "Curl", sets: sets22(22) }] }, () => ({ id: "fork", modality: "weight_reps", name: "Curl (mine)" }));
    expect(notice(p, "sets-cut")).toEqual({ code: "sets-cut", names: ["Curl (mine)"] });
  });

  it("Review Focus 4: two logged exercises with one newest copy are named once", () => {
    const p = plan(
      {
        exercises: [
          { name: "Bench", exerciseId: "ex-b1", sets: sets22(22) },
          { name: "Bench old", exerciseId: "ex-b2", sets: sets22(21) },
        ],
      },
      () => ({ id: "fork", modality: "weight_reps", name: "Bench (mine)" }),
    );
    expect(notice(p, "sets-cut")).toEqual({ code: "sets-cut", names: ["Bench (mine)"] });
  });
});

describe("minor 1167 — over 8 sections, the empty ones are named apart", () => {
  const sectionsOf = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `s${i}`, name: `S${i}` }));
  const usedExcept = (n: number, empty: number) =>
    Array.from({ length: n }, (_, i) => i)
      .filter((i) => i !== empty)
      .map((i) => ({ name: `E${i}`, section: `s${i}` }));

  it("minor 1167: nine sections, the last one empty", () => {
    const p = plan({ sections: sectionsOf(9), exercises: usedExcept(9, 8) });
    expect(notice(p, "sections-left-out")).toEqual({ code: "sections-left-out", count: 1, names: [], emptyNames: ["S8"] });
  });

  it("minor 1167: no empty section leaving keeps today's shape", () => {
    const p = plan({
      sections: Array.from({ length: 7 }, (_, i) => ({ id: `s${i}`, name: `S${i}` })),
      exercises: [
        { name: "A0", section: "s0" },
        { name: "L1" },
        ...[1, 2, 3, 4, 5, 6].map((i) => ({ name: `A${i}`, section: `s${i}` })),
        { name: "L2" },
      ],
    });
    expect(notice(p, "sections-left-out")).toEqual({ code: "sections-left-out", count: 1, names: ["Other exercises"] });
    expect(notice(p, "sections-left-out")).not.toHaveProperty("emptyNames");
  });
});

describe("minor 1168 — joined is decided after the 30-exercise cut", () => {
  const split = (lead: number) =>
    plan({
      sections: [
        { id: "sX", name: "X" },
        { id: "sA", name: "A" },
        { id: "sB", name: "B" },
      ],
      exercises: [
        ...Array.from({ length: lead }, (_, i) => ({ name: `X${i}`, section: "sX" })),
        { name: "a1", section: "sA" },
        { name: "b1", section: "sB" },
        { name: "a2", section: "sA" },
      ],
    });

  it("minor 1168: a second piece cut by the limit joins nothing", () => {
    const p = split(29);
    expect(ids(p)).toHaveLength(30);
    expect(ids(p)).toContain("ex-a1");
    expect(ids(p)).not.toContain("ex-a2");
    expect(codes(p)).not.toContain("section-joined");
  });

  it("Review Focus 3: a joined section whose pieces both survive is still named", () => {
    const p = split(28);
    expect(ids(p)).toContain("ex-a2");
    expect(notice(p, "section-joined")).toEqual({ code: "section-joined", names: ["A"] });
  });
});

describe("minor 1169 — sets cut lists a name once", () => {
  const sets22 = (n: number) => Array.from({ length: n }, () => ({}));

  it("minor 1169: two exercises named alike, each over 20 sets", () => {
    const p = plan({
      exercises: [
        { name: "Squat", exerciseId: "ex-s1", sets: sets22(22) },
        { name: "Squat", exerciseId: "ex-s2", sets: sets22(21) },
      ],
    });
    expect(notice(p, "sets-cut")).toEqual({ code: "sets-cut", names: ["Squat"] });
  });
});

describe("minor 1305 — only a section the workout had no exercises in is called empty", () => {
  it("minor 1305: a section whose exercises all left the catalog leaves with their exercises", () => {
    const p = plan(
      {
        sections: Array.from({ length: 9 }, (_, i) => ({ id: `s${i}`, name: `S${i}` })),
        exercises: Array.from({ length: 9 }, (_, i) => ({ name: `E${i}`, section: `s${i}` })),
      },
      (id) => (id === "ex-E8" ? null : undefined),
    );
    expect(notice(p, "exercises-left-out")).toEqual({ code: "exercises-left-out", names: ["E8"] });
    expect(notice(p, "sections-left-out")).toEqual({ code: "sections-left-out", count: 1, names: ["S8"] });
  });

  it("minor 1305: beside a truly empty one, each goes in its own list", () => {
    const p = plan(
      {
        sections: Array.from({ length: 10 }, (_, i) => ({ id: `s${i}`, name: `S${i}` })),
        exercises: Array.from({ length: 10 }, (_, i) => i)
          .filter((i) => i !== 3)
          .map((i) => ({ name: `E${i}`, section: `s${i}` })),
      },
      (id) => (id === "ex-E5" ? null : undefined),
    );
    expect(notice(p, "sections-left-out")).toEqual({ code: "sections-left-out", count: 2, names: ["S5"], emptyNames: ["S3"] });
  });
});

describe("minor 1306 — sets cut compares names without case", () => {
  it("minor 1306: 'Squat' and 'squat', each over 20 sets, are listed once", () => {
    const sets22 = (n: number) => Array.from({ length: n }, () => ({}));
    const p = plan({
      exercises: [
        { name: "Squat", exerciseId: "ex-s1", sets: sets22(22) },
        { name: "squat", exerciseId: "ex-s2", sets: sets22(21) },
      ],
    });
    expect(notice(p, "sets-cut")).toEqual({ code: "sets-cut", names: ["Squat"] });
  });
});
