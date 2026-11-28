import { requiredMeasuresFor, type WorkoutDetail } from "@sin/core";

/**
 * Mirrors the server's finish rule (Spec 05.1): a `working` set with a null required measure
 * blocks Finish. `=== null`, never falsy — `reps: 0` is a legitimate failed attempt. Since Spec 06.7
 * AC17 this is the gate on the Finish tap: a hit shows the banner and stops there, with no request and
 * no op (offline included). The server stays the authority: its 409 incomplete-working-sets still fails
 * a finish that races (§6.6, 06.7 AC3).
 */
export function findIncompleteWorkingSets(detail: WorkoutDetail): string[] {
  const ids: string[] = [];
  for (const exercise of detail.exercises) {
    const required = requiredMeasuresFor(exercise.modalitySnapshot);
    for (const set of exercise.sets) {
      if (set.setType === "working" && required.some((measure) => set[measure] === null)) ids.push(set.id);
    }
  }
  return ids;
}
