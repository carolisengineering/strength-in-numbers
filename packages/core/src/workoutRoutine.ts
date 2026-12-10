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
  /** The name the editor shows for it (the newest copy's), for `sets-cut` (minor 840). */
  readonly name: string;
}

export type WorkoutRoutineNotice =
  | ImportNotice
  | { readonly code: "exercises-left-out"; readonly names: readonly string[] }
  /** Minor 842 (#417): sections the workout drew in two or more pieces, joined in the routine (their routine names). */
  | { readonly code: "section-joined"; readonly names: readonly string[] };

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
  /**
   * `WORKOUT_ROUTINE_OWN_NOTICE_CODES` first, in that order, then `IMPORT_NOTICE_ORDER`; never `superset-split`
   * (`supersetsAdjusted` covers it).
   */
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

/** 10.9's own notices, in the order they lead `notices` (before `IMPORT_NOTICE_ORDER`) (minor 1166). */
export const WORKOUT_ROUTINE_OWN_NOTICE_CODES = ["exercises-left-out", "section-joined"] as const;

type CountCode = "section-name-cut" | "section-note-cut" | "item-note-cut" | "items-left-out";

interface Segment {
  readonly name: string;
  readonly notes: string | null;
  readonly timer: SectionTimer | null;
  /** Made here from a loose run: its name is not the lifter's, so it is never reported as cut. */
  readonly made: boolean;
  /** A workout section with no surviving exercise: over 8 sections, these leave first (minor 839). */
  readonly empty: boolean;
  /**
   * The workout logged an exercise in it, even one that has since left the catalog. Over 8, only an empty section
   * that wasn't is named as left with no exercises (minor 1305).
   */
  readonly logged: boolean;
}

interface Placed {
  readonly exercise: WorkoutExerciseDetail;
  readonly resolved: ResolvedExercise;
  /** `null` = the loose top. Compared by identity until the sections are final. */
  readonly segment: Segment | null;
  /** Which piece of its segment the exercise was done in, from 0: a second piece means the section was joined. */
  readonly piece: number;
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
  const segmentOf = new Map<string, Segment>();
  let openRun: Segment | null = null;
  // Minor 842 (#417), owner ruling 2026-12-06: a routine can't hold a section twice, so the pieces join and a line
  // says so. `previous` is the segment of the previous kept exercise (the loose top is `null`), so an exercise left
  // out between two pieces moves nothing and joins nothing. Each exercise notes its piece; the line is decided after
  // the 30-exercise cut, from the pieces that survive it (minor 1168).
  let previous: Segment | null = null;
  const pieces = new Map<Segment, number>();
  const placed: Placed[] = kept.map(({ exercise, resolved }) => {
    const sectionId = exercise.sectionId as string | null;
    const section = sectionId === null ? undefined : sectionById.get(sectionId);
    let segment: Segment | null;
    let piece = 0;
    if (section !== undefined && sectionId !== null) {
      openRun = null;
      const made = segmentOf.get(sectionId);
      if (made === undefined) {
        segment = { name: section.name, notes: section.notes, timer: section.timer, made: false, empty: false, logged: true };
        segments.push(segment);
        segmentOf.set(sectionId, segment);
        pieces.set(segment, 0);
      } else {
        if (previous !== made) pieces.set(made, pieces.get(made)! + 1);
        piece = pieces.get(made)!;
        segment = made;
      }
    } else if (segments.length === 0) {
      segment = null;
    } else {
      if (openRun === null) {
        openRun = { name: options.otherSectionName, notes: null, timer: null, made: true, empty: false, logged: true };
        segments.push(openRun);
      }
      segment = openRun;
    }
    previous = segment;
    return { exercise, resolved, segment, piece };
  });
  // Minor 839 (#416), owner ruling 2026-12-06: an empty section keeps its place, right after the section before it
  // by position (first when there is none), and so before an "Other exercises" run that followed that section. The
  // workout screen (`sectionSegments`) places it before the first later section instead; the two differ only when
  // sections were done out of position order, and the routine follows the owner's rule (pinned by a test).
  let anchor: Segment | null = null;
  const loggedIn = new Set(exercises.map((e) => e.sectionId as string | null));
  for (const section of [...workout.sections].sort((a, b) => a.position - b.position)) {
    const used = segmentOf.get(section.id);
    if (used !== undefined) {
      anchor = used;
      continue;
    }
    const empty: Segment = {
      name: section.name,
      notes: section.notes,
      timer: section.timer,
      made: false,
      empty: true,
      logged: loggedIn.has(section.id),
    };
    segments.splice(anchor === null ? 0 : segments.indexOf(anchor) + 1, 0, empty);
    anchor = empty;
  }

  // (4) The first 8 sections; over 8, empty ones leave first, from the last one back and only as many as needed
  // (minor 839); then the rest leave with their exercises.
  const dropped = new Set<Segment>();
  for (let i = segments.length - 1; i >= 0 && segments.length - dropped.size > ROUTINE_SECTIONS_MAX; i -= 1) {
    if (segments[i]!.empty) dropped.add(segments[i]!);
  }
  const keptSegments = segments.filter((s) => !dropped.has(s)).slice(0, ROUTINE_SECTIONS_MAX);
  const indexOf = new Map(keptSegments.map((s, i) => [s, i]));
  if (segments.length > ROUTINE_SECTIONS_MAX) {
    // Minor 1167, owner ruling 2026-12-09: a section the workout had no exercises in is named apart. One whose
    // exercises all left the catalog drops with the empty ones but is named with those that left with their
    // exercises (minor 1305). `slice` only ever cuts sections with exercises, since every empty one drops first.
    const isBare = (s: Segment) => dropped.has(s) && !s.logged;
    const empty = segments.filter(isBare).map((s) => s.name);
    const withItems = segments.filter((s) => !indexOf.has(s) && !isBare(s)).map((s) => s.name);
    found.set("sections-left-out", {
      code: "sections-left-out",
      count: empty.length + withItems.length,
      names: withItems,
      ...(empty.length > 0 ? { emptyNames: empty } : {}),
    });
  }
  // (5) Routine order (the sort is stable, so each section keeps the workout's order), then the first 30.
  const rank = (p: Placed) => (p.segment === null ? -1 : indexOf.get(p.segment)!);
  const surviving = placed.filter((p) => p.segment === null || indexOf.has(p.segment)).sort((a, b) => rank(a) - rank(b));
  if (surviving.length > ROUTINE_ITEMS_MAX) count("items-left-out", surviving.length - ROUTINE_ITEMS_MAX);
  const items = surviving.slice(0, ROUTINE_ITEMS_MAX);

  // (6) One row per logged set, at most 20.
  // Minor 840: named as the editor's row shows it (the resolved copy's name), once per copy, and once per name
  // (minor 1169), compared trimmed and without case like routine names (minor 1306).
  const nameKey = (name: string) => name.trim().toLowerCase();
  const setsCut: string[] = [];
  const cutIds = new Set<string>();
  for (const { exercise, resolved } of items) {
    if (exercise.sets.length <= PLANNED_SETS_PER_ITEM_MAX || cutIds.has(resolved.id)) continue;
    if (setsCut.some((name) => nameKey(name) === nameKey(resolved.name))) continue;
    cutIds.add(resolved.id);
    setsCut.push(resolved.name);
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
  const sections = keptSegments.map((segment): ImportPlanSection => {
    const name = cutName(segment.name, SECTION_NAME_MAX);
    if (name !== segment.name && !segment.made) count("section-name-cut");
    const full = segment.notes ?? "";
    const notes = cutNote(full, SECTION_NOTES_MAX);
    if (notes !== full) count("section-note-cut");
    return { name, notes: blankToNull(notes), ...(segment.timer ? { timer: segment.timer } : {}) };
  });
  const piecesKept = new Map<Segment, Set<number>>();
  for (const { segment, piece } of items) {
    if (segment !== null) piecesKept.set(segment, (piecesKept.get(segment) ?? new Set<number>()).add(piece));
  }
  const joinedNames = keptSegments.flatMap((s, i) => ((piecesKept.get(s)?.size ?? 0) >= 2 ? [sections[i]!.name] : []));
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
      section: segment === null ? null : indexOf.get(segment)!,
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
      ...(joinedNames.length > 0 ? [{ code: "section-joined" as const, names: joinedNames }] : []),
      ...IMPORT_NOTICE_ORDER.flatMap((code) => (found.has(code) ? [found.get(code)!] : [])),
    ],
    supersetsAdjusted,
  };
}
