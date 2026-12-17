import type { ReactNode } from "react";

import styles from "./Field.module.css";

/**
 * The attributes a form control must carry to be wired to its `<Field>`:
 * the `id` the `<label>` points at, `aria-describedby` linking the hint and
 * error text, and `aria-invalid` while an error is shown.
 */
export interface FieldControlProps {
  readonly id: string;
  readonly "aria-describedby": string | undefined;
  readonly "aria-invalid": true | undefined;
}

export interface FieldProps {
  /** Stable id for the control; the label, hint and error ids derive from it. */
  id: string;
  label: string;
  /** Optional helper text shown under the control. */
  hint?: string;
  /** Validation message. When set it renders with `role="alert"` (AC9). */
  error?: string;
  /**
   * The control itself, as a function so the field can hand it the
   * attributes it must carry. Read like a backend middleware: `<Field>` owns
   * the label + messages, and injects the wiring; the caller still owns the
   * `<input>` / `<select>` and everything about it.
   *
   *   <Field id="displayName" label="Display name" error={errors.displayName}>
   *     {(control) => <input {...control} value={v} onChange={…} />}
   *   </Field>
   */
  children: (control: FieldControlProps) => ReactNode;
  /**
   * Spec 17.14 AC7: drawn at the right end of the label's line (the entry panel's rest slot at large text). Only when
   * given does the label sit in a line wrapper; every other field's markup is unchanged.
   */
  aside?: ReactNode;
}

/**
 * The one "has an aside" rule: the label line, the stepper's group and the Time group (minor 1127). True unless
 * the aside is `null`, `undefined`, a boolean or `""`; an element counts even if it renders nothing.
 */
export function hasAside(aside: ReactNode): boolean {
  return aside !== null && aside !== undefined && typeof aside !== "boolean" && aside !== "";
}

/**
 * Label + control + hint/error slot (Spec 04.1 §1, AC9). The label is
 * associated by `htmlFor`/`id` (tapping it focuses the control — a large
 * target on a phone), and the error is announced by screen readers via
 * `role="alert"` and reachable from the control via `aria-describedby`.
 */
export function Field({ id, label, hint, error, children, aside }: FieldProps) {
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(" ") || undefined;
  const labelElement = (
    <label className={styles.label} htmlFor={id}>
      {label}
    </label>
  );

  return (
    <div className={styles.field}>
      {hasAside(aside) ? (
        <div className={styles.labelLine}>
          {labelElement}
          {aside}
        </div>
      ) : (
        labelElement
      )}
      {children({
        id,
        "aria-describedby": describedBy,
        "aria-invalid": error ? true : undefined,
      })}
      {hint ? (
        <p className={styles.hint} id={hintId}>
          {hint}
        </p>
      ) : null}
      {error ? (
        <p className={styles.error} id={errorId} role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
