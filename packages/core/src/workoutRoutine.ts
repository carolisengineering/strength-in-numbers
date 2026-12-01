/**
 * Spec 10.9 §6.1 — pure: a finished workout as routine content within `RoutineWriteSchema`'s bounds, the way
 * `buildImportPlan` does it for text. Every cut is a notice code (#57: the web maps codes to static copy; no
 * message text here, and the two names a screen would word are passed in). No I/O, no DOM, no Node APIs.
 */
import { forbiddenMeasuresFor } from "./dto/set-entry.js";
import { PLANNED_REPS_MAX, PLANNED_REPS_MIN, PLANNED_SETS_PER_ITEM_MAX, type PlannedSet } from "./dto/planned-set.js";
import { ROUTINE_SECTIONS_MAX, SECTION_NAME_MAX, SECTION_NOTES_MAX } from "./dto/routine-section.js";
import {
  REST_SECONDS_MAX,
  ROUTINE_ITEM_NOTES_MAX,
  ROUTINE_ITEMS_MAX,
  ROUTINE_NAME_MAX,
  ROUTINE_NOTES_MAX,
  SUPERSET_GROUP_MEMBERS_MAX,
} from "./dto/routine.js";
import type { SectionTimer } from "./dto/section-timer.js";
import type { WorkoutDetail, WorkoutExerciseDetail } from "./dto/workout.js";
import type { Modality } from "./enums.js";
import { cutName, cutNote, IMPORT_NOTICE_ORDER, type ImportNotice, type ImportNoticeCode, type ImportPlanSection } from "./importPlan.js";

/** The exercise a routine item should use for a workout's exercise: the lifter's newest copy, with its type now. */
export interface ResolvedExercise {
  readonly id: string;
  readonly modality: Modality;
}

export type WorkoutRoutineNotice = ImportNotice | { readonly code: "exercises-left-out"; readonly names: readonly string[] };

export interface WorkoutRoutineItem {
  readonly exerciseId: string;
  /** Index into `plan.sections`; `null` = loose. */
  readonly section: number | null;
  /** 1, 2, 3 … by first appearance; 2–8 members; never spans a section. */
  readonly supersetGroup: number | null;
  readonly notes: string | null;
  readonly targetRpe: number | null;
  readonly restSeconds: number | null;
  /** One per logged set, at most 20; `[]` = no plan. */
  readonly rows: readonly PlannedSet[];
}

export interface WorkoutRoutinePlan {
  readonly name: string;
  readonly notes: string | null;
  readonly sections: readonly ImportPlanSection[];
  /** Routine order: loose, then section by section, each in the workout's order. */
  readonly items: readonly WorkoutRoutineItem[];
  /** `exercises-left-out` first, then `IMPORT_NOTICE_ORDER`; never `superset-split` (`supersetsAdjusted` covers it). */
  readonly notices: readonly WorkoutRoutineNotice[];
  /** The supersets differ from the ones the workout screen drew. */
  readonly supersetsAdjusted: boolean;
}

export interface WorkoutRoutineOptions {
  /** The name when the workout has no title and was not started from a routine. */
  readonly fallbackName: string;
  /** The name of a section made from a loose run after or between sections. */
  readonly otherSectionName: string;
}

type CountCode = "section-name-cut" | "section-note-cut" | "item-note-cut" | "items-left-out";

interface Segment {
  readonly name: string;
  readonly notes: string | null;
  readonly timer: SectionTimer | null;
  /** Made here from a loose run: its name is not the lifter's, so it is never reported as cut. */
  readonly made: boolean;
}

interface Placed {
  readonly exercise: WorkoutExerciseDetail;
  readonly resolved: ResolvedExercise;
  readonly segment: number | null;
}

const blankToNull = (text: string): string | null => (text === "" ? null : text);

/**
 * Runs of 2 or more consecutive members with the same group in the same place, as lists of ids. This is what a
 * screen draws as a superset: a stored group on a lone exercise, or one that crosses a section, is no run.
 */
function runsOf<P>(members: readonly { readonly id: string; readonly group: number | null; readonly place: P }[]): string[][] {
  const runs: string[][] = [];
  let open: string[] = [];
  const close = () => {
    if (open.length >= 2) runs.push(open);
    open = [];
  };
  members.forEach((member, i) => {
    const prev = members[i - 1];
    if (prev === undefined || member.group === null || prev.group !== member.group || prev.place !== member.place) close();
    if (member.group !== null) open.push(member.id);
  });
  close();
  return runs;
}

const keysOf = (groups: readonly (readonly string[])[]): string[] => groups.map((ids) => ids.join(" ")).sort();

function rowsOf(exercise: WorkoutExerciseDetail, modality: Modality): PlannedSet[] {
  const refused = forbiddenMeasuresFor(modality);
  const takesReps = !refused.includes("reps");
  const takesWeight = !refused.includes("weight");
  return exercise.sets.slice(0, PLANNED_SETS_PER_ITEM_MAX).map((set) => {
    const reps = takesReps && set.reps !== null && set.reps >= PLANNED_REPS_MIN && set.reps <= PLANNED_REPS_MAX ? set.reps : null;
    const weighted = takesWeight && set.weight !== null && set.weightUnit !== null;
    return {
      setType: set.setType,
      repsLow: reps,
      repsHigh: reps,
      weight: weighted ? set.weight : null,
      weightUnit: weighted ? set.weightUnit : null,
    };
  });
}

const rpeOk = (rpe: number | null): rpe is number => rpe !== null && rpe >= 6 && rpe <= 10 && Number.isInteger(rpe * 2);
const restOk = (rest: number | null): rest is number => rest !== null && Number.isInteger(rest) && rest >= 0 && rest <= REST_SECONDS_MAX;

export function routinePlanFromWorkout(
  workout: WorkoutDetail,
  resolve: (exerciseId: string) => ResolvedExercise | null,
  options: WorkoutRoutineOptions,
): WorkoutRoutinePlan {
  const found = new Map<ImportNoticeCode, ImportNotice>();
  const count = (code: CountCode, n = 1) => {
    const prev = found.get(code);
    found.set(code, { code, count: (prev && "count" in prev ? prev.count : 0) + n });
  };

  // (1) The exercises in the order they were done.
  const exercises = [...workout.exercises].sort((a, b) => a.position - b.position);
  const drawn = runsOf(exercises.map((e) => ({ id: e.id as string, group: e.supersetGroup, place: e.sectionId as string | null })));
  /** Which drawn superset each exercise was in. Only these may be linked: a stored group number alone links nothing. */
  const drawnRunOf = new Map<string, number>();
  drawn.forEach((run, r) => run.forEach((id) => drawnRunOf.set(id, r)));

  // (2) Each one as the catalog has it now; the missing ones leave, named once each.
  const leftOut: string[] = [];
  const kept: { exercise: WorkoutExerciseDetail; resolved: ResolvedExercise }[] = [];
  for (const exercise of exercises) {
    const resolved = resolve(exercise.exerciseId);
    if (resolved !== null) kept.push({ exercise, resolved });
    else if (!leftOut.includes(exercise.exerciseNameSnapshot)) leftOut.push(exercise.exerciseNameSnapshot);
  }

  // (3) Sections by first appearance; a loose run after the first sectioned exercise becomes a section of its own.
  const sectionById = new Map(workout.sections.map((s) => [s.id as string, s]));
  const segments: Segment[] = [];
  const segmentOf = new Map<string, number>();
  let openRun: number | null = null;
  const placed: Placed[] = kept.map(({ exercise, resolved }) => {
    const sectionId = exercise.sectionId as string | null;
    const section = sectionId === null ? undefined : sectionById.get(sectionId);
    if (section !== undefined && sectionId !== null) {
      openRun = null;
      let index = segmentOf.get(sectionId);
      if (index === undefined) {
        index = segments.push({ name: section.name, notes: section.notes, timer: section.timer, made: false }) - 1;
        segmentOf.set(sectionId, index);
      }
      return { exercise, resolved, segment: index };
    }
    if (segments.length === 0) return { exercise, resolved, segment: null };
    openRun ??= segments.push({ name: options.otherSectionName, notes: null, timer: null, made: true }) - 1;
    return { exercise, resolved, segment: openRun };
  });
  for (const section of [...workout.sections].sort((a, b) => a.position - b.position)) {
    if (!segmentOf.has(section.id)) segments.push({ name: section.name, notes: section.notes, timer: section.timer, made: false });
  }

  // (4) The first 8 sections; the rest leave with their exercises.
  if (segments.length > ROUTINE_SECTIONS_MAX) {
    const names = segments.slice(ROUTINE_SECTIONS_MAX).map((s) => s.name);
    found.set("sections-left-out", { code: "sections-left-out", count: names.length, names });
  }
  // (5) Routine order (the sort is stable, so each section keeps the workout's order), then the first 30.
  const rank = (p: Placed) => p.segment ?? -1;
  const surviving = placed.filter((p) => p.segment === null || p.segment < ROUTINE_SECTIONS_MAX).sort((a, b) => rank(a) - rank(b));
  if (surviving.length > ROUTINE_ITEMS_MAX) count("items-left-out", surviving.length - ROUTINE_ITEMS_MAX);
  const items = surviving.slice(0, ROUTINE_ITEMS_MAX);

  // (6) One row per logged set, at most 20.
  const setsCut: string[] = [];
  for (const { exercise } of items) {
    if (exercise.sets.length > PLANNED_SETS_PER_ITEM_MAX && !setsCut.includes(exercise.exerciseNameSnapshot)) setsCut.push(exercise.exerciseNameSnapshot);
  }
  if (setsCut.length > 0) found.set("sets-cut", { code: "sets-cut", names: setsCut });

  // (7) Supersets: what is left of each drawn superset, in chunks of 8, numbered by first appearance. The runs are
  // read from the drawn supersets, never from the stored group numbers: two exercises that only share a number (a
  // split group from an import) must not become a superset because the exercise between them was left out.
  const groupOf = new Map<string, number>();
  const groups: string[][] = [];
  for (const run of runsOf(items.map((p) => ({ id: p.exercise.id as string, group: drawnRunOf.get(p.exercise.id) ?? null, place: p.segment })))) {
    for (let c = 0; c < run.length; c += SUPERSET_GROUP_MEMBERS_MAX) {
      const chunk = run.slice(c, c + SUPERSET_GROUP_MEMBERS_MAX);
      if (chunk.length < 2) continue;
      groups.push(chunk);
      chunk.forEach((id) => groupOf.set(id, groups.length));
    }
  }
  const before = keysOf(drawn);
  const after = keysOf(groups);
  const supersetsAdjusted = before.length !== after.length || before.some((key, i) => key !== after[i]);

  // (8) Names and notes.
  const sections = segments.slice(0, ROUTINE_SECTIONS_MAX).map((segment): ImportPlanSection => {
    const name = cutName(segment.name, SECTION_NAME_MAX);
    if (name !== segment.name && !segment.made) count("section-name-cut");
    const full = segment.notes ?? "";
    const notes = cutNote(full, SECTION_NOTES_MAX);
    if (notes !== full) count("section-note-cut");
    return { name, notes: blankToNull(notes), ...(segment.timer ? { timer: segment.timer } : {}) };
  });
  // The workout's own title, else the name of the routine it was started from (what History shows for it), else the
  // name the caller gives a workout with neither.
  const fullName = [workout.title, workout.routineName].map((text) => (text ?? "").trim()).find((text) => text !== "") ?? options.fallbackName;
  const name = cutName(fullName, ROUTINE_NAME_MAX);
  if (name !== fullName) found.set("name-cut", { code: "name-cut" });
  const fullNotes = [workout.routineNotes, workout.notes].flatMap((text) => (text !== null && text.trim() !== "" ? [text.trim()] : [])).join("\n\n");
  const notes = cutNote(fullNotes, ROUTINE_NOTES_MAX);
  if (notes !== fullNotes) found.set("routine-note-cut", { code: "routine-note-cut" });

  const planItems = items.map(({ exercise, resolved, segment }): WorkoutRoutineItem => {
    const fullNote = exercise.notes ?? "";
    const note = cutNote(fullNote, ROUTINE_ITEM_NOTES_MAX);
    if (note !== fullNote) count("item-note-cut");
    return {
      exerciseId: resolved.id,
      section: segment,
      supersetGroup: groupOf.get(exercise.id) ?? null,
      notes: blankToNull(note),
      targetRpe: rpeOk(exercise.targetRpe) ? exercise.targetRpe : null,
      restSeconds: restOk(exercise.restSeconds) ? exercise.restSeconds : null,
      rows: rowsOf(exercise, resolved.modality),
    };
  });

  return {
    name,
    notes: blankToNull(notes),
    sections,
    items: planItems,
    notices: [
      ...(leftOut.length > 0 ? [{ code: "exercises-left-out" as const, names: leftOut }] : []),
      ...IMPORT_NOTICE_ORDER.flatMap((code) => (found.has(code) ? [found.get(code)!] : [])),
    ],
    supersetsAdjusted,
  };
}
