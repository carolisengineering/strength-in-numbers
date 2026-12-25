import type { ReactNode } from "react";

import { Button } from "../../ui/Button";
import { Field, hasAside } from "../../ui/Field";
import fieldStyles from "../../ui/Field.module.css";
import styles from "./NumberStepper.module.css";

/** What every stepper takes, whichever layout. */
export interface NumberStepperBase {
  id: string;
  /** The input's own label ("Weight", "Reps"): tests and voice control address the field by it. */
  label: string;
  /** Shown under the number and named in the group ("Weight · lb"); omitted for reps: no unit, no group (#519). */
  unit?: string | undefined;
  value: string;
  inputMode: "decimal" | "numeric";
  error?: string | undefined;
  /** Spec 17.8 AC3: the buttons' visible text, their step ("−5", "+5"); built by `stepText`. */
  decreaseText: string;
  increaseText: string;
  /** Spec 17.8 AC4: each name starts with its visible text ("−5 lb, decrease weight for Bench"); built by `stepName`. */
  decreaseLabel: string;
  increaseLabel: string;
  canDecrease: boolean;
  canIncrease: boolean;
  onChange: (value: string) => void;
  onDecrease: () => void;
  onIncrease: () => void;
}

/**
 * Spec 17.9 §5.2 (option B), the dock only: `"row"` puts the caption at the left of the field's box and the unit at its
 * right, in the one row between − and +, with no label line above and no unit line under, so it takes neither `below`
 * nor `labelAside` (minor 1355: a type error, not a silent drop). `"stack"` (the default) is 17.8's: the label above the
 * row and the unit under it, for the inline panel and every sheet.
 */
export type NumberStepperProps = NumberStepperBase &
  (
    | {
        layout?: "stack";
        /**
         * Spec 17.8 AC16: drawn under the row in the unit line's place (the edit sheet's unit strip), inside the Field,
         * so an error still goes under the value and its unit together (#203).
         */
        below?: ReactNode;
        /** Spec 17.14 AC7: drawn at the right end of the label's line (the entry panel's rest slot at large text). */
        labelAside?: ReactNode;
      }
    | { layout: "row"; below?: never; labelAside?: never }
  );

export interface StepperFrameProps {
  decreaseText: string;
  increaseText: string;
  decreaseLabel: string;
  increaseLabel: string;
  canDecrease: boolean;
  canIncrease: boolean;
  onDecrease: () => void;
  onIncrease: () => void;
  /** The center of the row: one input (`NumberStepper`) or a duration's two fields (Spec 17.8 AC11). */
  children: ReactNode;
  /**
   * Minor 814: when given, the row is the measure's `role="group"` with these names, because the rest slot sits on the
   * label line and must not be read inside the group.
   */
  group?: { "aria-label"?: string; "aria-labelledby"?: string };
}

/**
 * Spec 17.8 §6.1: the − and + buttons around whatever sits in the middle, on one grid row (`data-stepper-row`, the
 * harness's hook). A duration stepper is this frame around two fields, a sibling of `NumberStepper`, not a second
 * implementation.
 */
export function StepperFrame({ decreaseText, increaseText, decreaseLabel, increaseLabel, canDecrease, canIncrease, onDecrease, onIncrease, children, group }: StepperFrameProps) {
  return (
    <div className={styles.row} data-stepper-row {...(group ? { role: "group", ...group } : {})}>
      <Button variant="secondary" className={styles.step} aria-label={decreaseLabel} disabled={!canDecrease} onClick={onDecrease}>
        {decreaseText}
      </Button>
      {children}
      <Button variant="secondary" className={styles.step} aria-label={increaseLabel} disabled={!canIncrease} onClick={onIncrease}>
        {increaseText}
      </Button>
    </div>
  );
}

/**
 * Spec 17.1 §6.4: − number +. The number stays a text input (AC20): focus selects it so typing replaces it. A button
 * at its limit is disabled, not hidden. Each tap is an ordinary edit (`onChange` → the draft's `edit` action, AC21).
 * Spec 17.8 AC1–AC3: the label sits above one grid row that holds the buttons and the input, so the buttons are
 * centered on the number by structure (D2), and each button shows its step as text, not an icon (D1).
 */
export function NumberStepper({ layout = "stack", id, label, unit, below, labelAside, value, inputMode, error, decreaseText, increaseText, decreaseLabel, increaseLabel, canDecrease, canIncrease, onChange, onDecrease, onIncrease }: NumberStepperProps) {
  if (layout === "row") {
    return <RowStepper {...{ id, label, unit, value, inputMode, error, decreaseText, increaseText, decreaseLabel, increaseLabel, canDecrease, canIncrease, onChange, onDecrease, onIncrease }} />;
  }
  // A group only when it carries a unit ("Weight · lb"). A unitless group named like its input ("Reps") would give two
  // controls the same name, and an unnamed one says only "group" (#519), so Reps, the result sheet's Rounds and Reps,
  // and a carry's Distance have none. The ± buttons are named in full either way.
  const name = unit ? { "aria-label": `${label} · ${unit}` } : null;
  // Minor 814: with the rest slot on the label line, the group is the − number + row, so the slot isn't read inside it.
  // Only attributes move: the node tree is the same either way, so the input never remounts.
  const onLabelLine = hasAside(labelAside);
  return (
    <div {...(name && !onLabelLine ? { role: "group", ...name } : {})} className={styles.stepper}>
      <Field id={id} label={label} error={error} aside={labelAside}>
        {(control) => (
          <>
            <StepperFrame {...{ decreaseText, increaseText, decreaseLabel, increaseLabel, canDecrease, canIncrease, onDecrease, onIncrease }} group={name && onLabelLine ? name : undefined}>
              <input
                {...control}
                className={styles.input}
                type="text"
                inputMode={inputMode}
                autoComplete="off"
                value={value}
                onFocus={(event) => event.currentTarget.select()}
                onChange={(event) => onChange(event.target.value)}
              />
            </StepperFrame>
            {below ?? (
              // Always present, so two steppers side by side line up on their inputs; empty for reps.
              <span className={styles.unit} aria-hidden="true">
                {unit ?? " "}
              </span>
            )}
          </>
        )}
      </Field>
    </div>
  );
}

/**
 * Spec 17.9 §5.2, option B: − [caption · figure · unit] +. The caption is still the input's `<label>` (a tap on it
 * focuses the field), the unit is `aria-hidden` as the stacked unit line is, and the group follows #519's rule: only
 * with a unit, named "Weight · kg". An error is a line under the row, as `Field` draws it. No `labelAside`: the dock
 * keeps the rest slot on its label row (AC16).
 */
function RowStepper({ id, label, unit, value, inputMode, error, decreaseText, increaseText, decreaseLabel, increaseLabel, canDecrease, canIncrease, onChange, onDecrease, onIncrease }: NumberStepperBase) {
  const errorId = error ? `${id}-error` : undefined;
  return (
    <div {...(unit ? { role: "group", "aria-label": `${label} · ${unit}` } : {})} className={`${styles.stepper} ${styles.rowStepper}`}>
      <StepperFrame {...{ decreaseText, increaseText, decreaseLabel, increaseLabel, canDecrease, canIncrease, onDecrease, onIncrease }}>
        <div className={styles.box} data-row-box="">
          <label className={styles.caption} htmlFor={id}>
            {label}
          </label>
          <input
            id={id}
            aria-describedby={errorId}
            aria-invalid={error ? true : undefined}
            className={`${styles.input} ${styles.rowInput}`}
            type="text"
            inputMode={inputMode}
            autoComplete="off"
            value={value}
            onFocus={(event) => event.currentTarget.select()}
            onChange={(event) => onChange(event.target.value)}
          />
          {unit ? (
            <span className={styles.rowUnit} aria-hidden="true">
              {unit}
            </span>
          ) : null}
        </div>
      </StepperFrame>
      {error ? (
        <p className={fieldStyles.error} id={errorId} role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
