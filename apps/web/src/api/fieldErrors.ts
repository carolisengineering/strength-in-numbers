import type { ProblemFieldError } from "./problem";

/** The form message for a `422` whose errors name no field the form can show. */
const NOT_ACCEPTED = "Some of these values were not accepted.";

/**
 * Sorts a `422`'s errors into the form's fields and a form message. `fieldOf` names the field a path belongs to (or
 * null); the first message per field wins, and every other message joins the form message, in order. A `422` with no
 * errors, or whose unplaced messages are empty, says `NOT_ACCEPTED`; one whose every message found a field has no form
 * message (null).
 */
export function placeFieldErrors<F extends string>(
  errors: readonly ProblemFieldError[],
  fieldOf: (path: string) => F | null,
): { fieldErrors: Partial<Record<F, string>>; formError: string | null } {
  const fieldErrors: Partial<Record<F, string>> = {};
  const unplaced: string[] = [];
  for (const { path, message } of errors) {
    const field = fieldOf(path);
    if (field !== null) fieldErrors[field] ??= message;
    else unplaced.push(message);
  }
  const formError = unplaced.length > 0 || errors.length === 0 ? unplaced.join(" ") || NOT_ACCEPTED : null;
  return { fieldErrors, formError };
}
