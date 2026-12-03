import type { WorkoutExerciseDetail } from "@sin/core";

import { ConfirmDialog } from "../../ui/ConfirmDialog";
import { plural } from "../../ui/text";

export interface RemoveExerciseDialogProps {
  /** The exercise whose Remove was tapped; `null` keeps the dialog closed. */
  exercise: WorkoutExerciseDetail | null;
  /** The edit screen passes its remove mutation's pending state; the live screen passes nothing. */
  busy?: boolean;
  onConfirm: (exercise: WorkoutExerciseDetail) => void;
  onCancel: () => void;
}

/** "Remove {name}?" with how many sets go with it: both workout screens ask it for an exercise with logged sets (refactor PR 8b). */
export function RemoveExerciseDialog({ exercise, busy, onConfirm, onCancel }: RemoveExerciseDialogProps) {
  return (
    <ConfirmDialog
      open={exercise !== null}
      title={exercise ? `Remove ${exercise.exerciseNameSnapshot}?` : "Remove exercise?"}
      confirmLabel="Remove"
      variant="danger"
      {...(busy !== undefined ? { busy } : {})}
      onConfirm={() => exercise && onConfirm(exercise)}
      onCancel={onCancel}
    >
      <p>{exercise ? `${plural(exercise.sets.length, "set", "sets")} will be deleted.` : null}</p>
    </ConfirmDialog>
  );
}
