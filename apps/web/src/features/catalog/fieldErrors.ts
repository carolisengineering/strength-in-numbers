import { placeFieldErrors } from "../../api/fieldErrors";
import type { ApiError } from "../../api/problem";
import type { ExerciseFieldName } from "./ExerciseFields";

/** The custom-exercise cap's text (Spec 06.0 AC28): the create form and the copy (Spec 18.2 AC45) share it. */
export const EXERCISE_LIMIT_MESSAGE = "You've reached the maximum number of custom exercises.";

const FIELD_NAMES: readonly ExerciseFieldName[] = ["name", "modality", "primaryMuscleId", "secondaryMuscleIds", "equipmentId"];
const isFieldName = (value: string): value is ExerciseFieldName => (FIELD_NAMES as readonly string[]).includes(value);

/** The fields rendered inside "More details". */
const DETAIL_FIELDS: readonly ExerciseFieldName[] = ["primaryMuscleId", "secondaryMuscleIds", "equipmentId"];

/**
 * A `422` onto the exercise fields (Spec 06.0 AC29; shared with Spec 18.2's Edit sheet, AC42): each message under its
 * field, the rest as the form message, and `openDetails` when a message lands under the collapsed "More details".
 */
export function mapExerciseFieldErrors(error: ApiError): {
  fieldErrors: Partial<Record<ExerciseFieldName, string>>;
  formError: string | undefined;
  openDetails: boolean;
} {
  const { fieldErrors, formError } = placeFieldErrors(error.errors, (path) => {
    // The API joins nested paths with "." (`secondaryMuscleIds.0`).
    const field = path.split(".")[0] ?? "";
    return isFieldName(field) ? field : null;
  });
  return {
    fieldErrors,
    formError: formError ?? undefined,
    openDetails: DETAIL_FIELDS.some((field) => fieldErrors[field] !== undefined),
  };
}
