import { deriveTargets, type WorkoutRoutinePlan } from "@sin/core";

import type { Draft, DraftItem, DraftSection, DraftSet } from "../routineDraft";

/**
 * Spec 10.9 AC3, AC11, pure: a workout's routine plan as an ordinary editor draft (the counterpart of
 * `draftFromImport`). Fresh keys everywhere. An item with logged sets is in plan mode, one row per set; one with
 * none is an empty quick line. The draft starts dirty so the leave guard is armed.
 */
export function draftFromWorkout(plan: WorkoutRoutinePlan): Draft {
  const sections: DraftSection[] = plan.sections.map((section) => ({ key: crypto.randomUUID(), name: section.name, notes: section.notes ?? "", timer: section.timer ?? null }));
  const items: DraftItem[] = plan.items.map((item) => {
    const rows: DraftSet[] = item.rows.map((row) => ({ key: crypto.randomUUID(), ...row }));
    return {
      key: crypto.randomUUID(),
      exerciseId: item.exerciseId,
      notes: item.notes,
      supersetGroup: item.supersetGroup,
      sectionKey: item.section === null ? null : sections[item.section]!.key,
      targetRpe: item.targetRpe,
      restSeconds: item.restSeconds,
      weight: null,
      weightUnit: null,
      ...deriveTargets(rows),
      plan: rows.length > 0 ? rows : null,
    };
  });
  return { name: plan.name, notes: plan.notes ?? "", sections, items, dirty: true, adjusted: plan.supersetsAdjusted, unlinkNotice: false };
}
