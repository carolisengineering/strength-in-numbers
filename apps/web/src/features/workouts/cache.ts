import type { SessionPatch, SetEntry, WorkoutDetail, WorkoutExercise, WorkoutSection } from "@sin/core";

const bySetNumber = (a: SetEntry, b: SetEntry): number => a.setNumber - b.setNumber;

/** Replace the set with the same id, or insert it; sets stay ordered by `setNumber`. Pure. */
export function withSetUpserted(detail: WorkoutDetail, set: SetEntry): WorkoutDetail {
  if (!detail.exercises.some((e) => e.id === set.workoutExerciseId)) return detail;
  return {
    ...detail,
    exercises: detail.exercises.map((e) =>
      e.id === set.workoutExerciseId
        ? { ...e, sets: [...e.sets.filter((s) => s.id !== set.id), set].sort(bySetNumber) }
        : e,
    ),
  };
}

/**
 * Drop a set, named by its id or by its `clientGeneratedId` (Spec 06.2: a sheet opened on a pending set
 * still holds the client key after the row took its server id). Exercises it was not in keep reference
 * equality. Pure.
 */
export function withSetRemoved(detail: WorkoutDetail, setId: string): WorkoutDetail {
  const named = (s: SetEntry) => s.id === setId || s.clientGeneratedId === setId;
  if (!detail.exercises.some((e) => e.sets.some(named))) return detail;
  return {
    ...detail,
    exercises: detail.exercises.map((e) => (e.sets.some(named) ? { ...e, sets: e.sets.filter((s) => !named(s)) } : e)),
  };
}

/** Spec 10.7 AC37 / AC42: a section response is the whole truth for its row — replace it by id, keeping position order. Pure. */
export function withSection(detail: WorkoutDetail, section: WorkoutSection): WorkoutDetail {
  if (!detail.sections.some((s) => s.id === section.id)) return detail;
  return { ...detail, sections: detail.sections.map((s) => (s.id === section.id ? section : s)).sort((a, b) => a.position - b.position) };
}

/** Spec 10.7 AC37 / AC42: a `204` clear — drop one round, or null the result, of the cached section. Pure. */
export function withSectionCleared(detail: WorkoutDetail, sectionId: string, what: { round: number } | "result"): WorkoutDetail {
  const section = detail.sections.find((s) => s.id === sectionId);
  if (!section) return detail;
  const next =
    what === "result"
      ? section.result === null
        ? section
        : { ...section, result: null }
      : section.roundTimes.some((t) => t.round === what.round)
        ? { ...section, roundTimes: section.roundTimes.filter((t) => t.round !== what.round) }
        : section;
  return next === section ? detail : { ...detail, sections: detail.sections.map((s) => (s.id === sectionId ? next : s)) };
}

/** Write a note edit's result into the cached workout: only `notes` and `updatedAt` change (Spec 10.3 AC28). Pure. */
export function withExerciseNotes(detail: WorkoutDetail, exercise: Pick<WorkoutExercise, "id" | "notes" | "updatedAt">): WorkoutDetail {
  const current = detail.exercises.find((e) => e.id === exercise.id);
  if (!current || (current.notes === exercise.notes && current.updatedAt === exercise.updatedAt)) return detail;
  return {
    ...detail,
    exercises: detail.exercises.map((e) => (e.id === exercise.id ? { ...e, notes: exercise.notes, updatedAt: exercise.updatedAt } : e)),
  };
}

/**
 * Spec 10.8 AC2: a regroup plan's patches applied to the cached workout, in order, as the server will apply them.
 * `{ supersetGroup }` sets that exercise's group. `{ position }` moves that exercise to that absolute index of the
 * position-ordered list, and every position is renumbered 0…n−1 (the server's reorder, Spec 05.0 D41). The numbers
 * are the planner's: nothing here works out a group. An unknown id is skipped; an exercise that doesn't change keeps
 * its object. Pure.
 */
export function withRegroupApplied(detail: WorkoutDetail, patches: readonly SessionPatch[]): WorkoutDetail {
  if (patches.length === 0) return detail;
  let list = [...detail.exercises].sort((a, b) => a.position - b.position);
  for (const patch of patches) {
    const from = list.findIndex((e) => e.id === patch.id);
    if (from < 0) continue;
    if ("position" in patch) {
      const [moved] = list.splice(from, 1);
      list.splice(Math.max(0, Math.min(patch.position, list.length)), 0, moved!);
    } else if (list[from]!.supersetGroup !== patch.supersetGroup) {
      list = list.map((e, i) => (i === from ? { ...e, supersetGroup: patch.supersetGroup } : e));
    }
  }
  return { ...detail, exercises: list.map((e, position) => (e.position === position ? e : { ...e, position })) };
}

/** Where each exercise sits and which group it carries: what a regroup changes, and nothing else. */
export interface LayoutRow {
  readonly id: string;
  readonly position: number;
  readonly supersetGroup: number | null;
}

export function layoutOf(detail: WorkoutDetail): LayoutRow[] {
  return detail.exercises.map((e) => ({ id: e.id, position: e.position, supersetGroup: e.supersetGroup }));
}

/**
 * Spec 10.8 AC4: put the cached workout's order and groups back to `layout` (the list as it was before a change
 * that then failed), keeping everything else: a set logged meanwhile stays. An exercise the layout doesn't name
 * goes after the named ones, in its current order. Positions are renumbered 0…n−1. Pure.
 */
export function withLayout(detail: WorkoutDetail, layout: readonly LayoutRow[]): WorkoutDetail {
  const rows = new Map(layout.map((row) => [row.id, row]));
  const place = (e: WorkoutExercise): number => rows.get(e.id)?.position ?? layout.length + e.position;
  const ordered = [...detail.exercises].sort((a, b) => place(a) - place(b));
  let changed = false;
  const exercises = ordered.map((e, position) => {
    const supersetGroup = rows.has(e.id) ? rows.get(e.id)!.supersetGroup : e.supersetGroup;
    if (e.position === position && e.supersetGroup === supersetGroup && detail.exercises[position] === e) return e;
    changed = true;
    return e.position === position && e.supersetGroup === supersetGroup ? e : { ...e, position, supersetGroup };
  });
  return changed ? { ...detail, exercises } : detail;
}
