import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { SET_TYPE_VALUES, type MeasureName, type Modality } from "@sin/core";

import { Button } from "../../ui/Button";
import { Segmented } from "../../ui/Segmented";
import { DISTANCE_UNIT_OPTIONS, WEIGHT_UNIT_OPTIONS } from "../units/unitOptions";
import { SET_TYPE_LABELS } from "./format";
import { visibleMeasures } from "./measures";
import type { DraftField, SetDraft } from "./setDraft";
import { NumberStepper, StepperFrame } from "./NumberStepper";
import stepperStyles from "./NumberStepper.module.css";
import {
  CALORIES_STEP,
  DISTANCE_STEP,
  DURATION_STEP_S,
  WEIGHT_STEP,
  caloriesAtLimit,
  distanceAtLimit,
  durationAtLimit,
  repsAtLimit,
  stepCalories,
  stepDistance,
  stepDuration,
  stepName,
  stepReps,
  stepText,
  stepWeight,
  weightAtLimit,
  type StepDirection,
} from "./stepper";
import { hasAside } from "../../ui/Field";
import fieldStyles from "../../ui/Field.module.css";
import styles from "./SetFields.module.css";
import { WarmupToggle } from "./WarmupToggle";

export type DraftEditField = keyof Omit<SetDraft, "attemptKey">;

interface SetFieldsBase {
  modality: Modality;
  draft: SetDraft;
  errors: Partial<Record<DraftField, string>>;
  onChange: (field: DraftEditField, value: string) => void;
  /** Makes each control's id unique on a screen with many cards. */
  idPrefix: string;
  /** Named in the steppers' accessible names ("+5 lb, increase weight for Bench", Spec 17.8 AC4, AC16). */
  exerciseName: string;
}

/**
 * `entry`: the current-set panel (steppers, the Warm-up toggle and More, Spec 17.1 / 17.7). `sheet`: the edit sheet's
 * layout, with the same steppers and the set type and units shown (Spec 17.8 AC16).
 */
export type SetFieldsProps = SetFieldsBase & {
  variant?: "sheet" | "entry";
  /** Minor 449 (entry only): the row's successful logs so far. More stays open until the lifter closes it or this changes. */
  logCount?: number;
  /**
   * Spec 17.14 AC7 (entry only): the panel's rest slot, when large text moves it off the name's line; drawn at the right
   * end of the first measure's label line ("Weight", "Reps", "Distance", "Time").
   */
  restSlot?: ReactNode;
  /** Spec 17.9 §5.2 (entry only): `"row"` in the dock, caption and unit inside each measure's row (option B). */
  layout?: StepperLayout;
  /** Spec 17.9 AC21 (entry only): drawn first in the panel's actions, before Warm-up (the dock edit's Cancel). */
  leading?: ReactNode;
  /** Spec 17.9 AC25 (entry only): drawn last inside More's block (the dock edit's Delete set). */
  moreExtra?: ReactNode;
};

type StepperLayout = "stack" | "row";

type Common = SetFieldsBase & { id: (name: string) => string };

const SET_TYPE_OPTIONS = SET_TYPE_VALUES.map((type) => ({ value: type, label: SET_TYPE_LABELS[type] }));

/** Minor 470: the sheet's and the panel's unit strips are one component. */
function UnitStrip({ measure, draft, onChange, id }: Pick<Common, "draft" | "onChange" | "id"> & { measure: "weight" | "distance" }) {
  return measure === "weight" ? (
    <Segmented name={id("weight-unit")} legend="Weight unit" options={WEIGHT_UNIT_OPTIONS} value={draft.weightUnit} onChange={(value) => onChange("weightUnit", value)} />
  ) : (
    // Spec 05.3 D20: ft joins m, km, mi.
    <Segmented name={id("distance-unit")} legend="Distance unit" options={DISTANCE_UNIT_OPTIONS} value={draft.distanceUnit} onChange={(value) => onChange("distanceUnit", value)} />
  );
}

/** Spec 17.7 AC6: four fixed types, compared at a glance, so a Segmented rather than a menu. */
function SetTypeField({ draft, onChange, id }: Common) {
  return (
    <Segmented
      name={id("type")}
      legend="Set type"
      options={SET_TYPE_OPTIONS}
      value={draft.setType}
      onChange={(value) => onChange("setType", value)}
      hint={draft.setType === "failure" ? "Couldn't complete a rep? Log 0 reps." : undefined}
    />
  );
}

/**
 * One of a duration's two inputs, wired like a `Field`'s control: named by `aria-label` ("Minutes" starts with the "min"
 * shown under it, "Seconds" with the "s", WCAG 2.5.3), its error below the row and linked by `aria-describedby`.
 */
function DurationInput({ name, label, value, error, onChange, id, className }: { name: "minutes" | "seconds"; label: string; value: string; error?: string | undefined; onChange: (v: string) => void; id: (n: string) => string; className: string | undefined }) {
  return (
    <input
      id={id(name)}
      aria-label={label}
      aria-describedby={error ? `${id(name)}-error` : undefined}
      aria-invalid={error ? true : undefined}
      className={className}
      type="text"
      inputMode="numeric"
      autoComplete="off"
      value={value}
      // Spec 17.8 AC17: focus selects the text, as a stepper's field does, so typing replaces it.
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

/**
 * The modality-driven inputs, shared by the entry panel and the edit sheet (Spec 06.1 §5.4, D8). The visible measures
 * are exactly the modality's required ones (`visibleMeasures`), so the UI cannot construct a body the server's
 * forbidden-measure rule would reject. Numeric fields are text inputs with `inputMode`, never `type="number"`.
 * Spec 17.1 Phase A: RPE is not shown; the draft still carries it, so an edit never clears a stored value.
 */
export function SetFields(props: SetFieldsProps) {
  const id = (name: string) => `${props.idPrefix}-${name}`;
  return props.variant === "entry" ? <EntryFields {...props} id={id} /> : <SheetFields {...props} id={id} />;
}

function SheetFields(props: Common) {
  const { draft, onChange, id } = props;
  // Spec 17.8 AC16: the sheet's label stays "Distance", so its unit strip names the unit; `nameCarryUnit` is off.
  const below = (measure: MeasureName): ReactNode =>
    measure === "weight" || measure === "distance" ? <UnitStrip measure={measure} draft={draft} onChange={onChange} id={id} /> : null;
  return (
    <div className={styles.fields}>
      <SetTypeField {...props} />
      <StepperMeasures {...props} nameCarryUnit={false} below={below} />
    </div>
  );
}

/**
 * Spec 17.1 §6.4–§6.5, Spec 17.8 AC11–AC13: one stepper per measure, weight, reps and calories as `NumberStepper`s,
 * distance stepping by its unit (`DISTANCE_STEP`), a duration as the same frame around its Minutes and Seconds fields.
 * `nameCarryUnit`: the entry panel's carry names its unit in the label ("Distance (ft)", Spec 18.1 D5), because the unit
 * is under More, so its stepper has no unit line. `below` is a weight's or distance's unit strip (the sheet's), drawn in
 * the unit line's place.
 */
function StepperMeasures({ modality, draft, errors, onChange, id, exerciseName, nameCarryUnit, below, restSlot, layout = "stack" }: Common & { nameCarryUnit: boolean; below?: (measure: MeasureName) => ReactNode; restSlot?: ReactNode; layout?: StepperLayout }) {
  // Spec 17.8 AC3–AC4: the button shows the bare step ("+5"); its name carries the unit ("+5 lb, increase weight for X").
  const weightStep = WEIGHT_STEP[draft.weightUnit];
  const weightStepNamed = `${weightStep} ${draft.weightUnit}`;
  const distanceStep = DISTANCE_STEP[draft.distanceUnit];
  const distanceStepNamed = `${distanceStep} ${draft.distanceUnit}`;
  const carryLabel = nameCarryUnit && modality === "weight_distance";
  const figure = `${styles.input} ${styles.figureInput}`;
  // Spec 17.14 AC7: only the first visible measure carries the rest slot.
  const first = visibleMeasures(modality)[0];
  const asideOf = (measure: MeasureName): ReactNode => (measure === first ? restSlot : undefined);
  // Minor 1355: the row layout takes no label-line aside or unit strip, so they are passed only with the stack.
  const placement = (measure: MeasureName, under?: ReactNode): { layout: "row" } | { layout: "stack"; below: ReactNode; labelAside: ReactNode } =>
    layout === "row" ? { layout: "row" } : { layout: "stack", below: under, labelAside: asideOf(measure) };
  const control = (measure: MeasureName): ReactNode => {
    switch (measure) {
      case "weight":
        return (
          <NumberStepper
            {...placement("weight", below?.("weight"))}
            id={id("weight")}
            label={modality === "weighted_bodyweight" ? "Added weight" : "Weight"}
            unit={draft.weightUnit}
            value={draft.weight}
            inputMode="decimal"
            error={errors.weight}
            decreaseText={stepText("down", weightStep)}
            increaseText={stepText("up", weightStep)}
            decreaseLabel={stepName("down", weightStepNamed, "weight", exerciseName)}
            increaseLabel={stepName("up", weightStepNamed, "weight", exerciseName)}
            canDecrease={!weightAtLimit(draft.weight, "down")}
            canIncrease={!weightAtLimit(draft.weight, "up")}
            onChange={(v) => onChange("weight", v)}
            onDecrease={() => onChange("weight", stepWeight(draft.weight, draft.weightUnit, "down"))}
            onIncrease={() => onChange("weight", stepWeight(draft.weight, draft.weightUnit, "up"))}
          />
        );
      case "reps":
        return (
          <NumberStepper
            {...placement("reps")}
            id={id("reps")}
            label="Reps"
            value={draft.reps}
            inputMode="numeric"
            error={errors.reps}
            decreaseText={stepText("down", 1)}
            increaseText={stepText("up", 1)}
            decreaseLabel={stepName("down", 1, "reps", exerciseName)}
            increaseLabel={stepName("up", 1, "reps", exerciseName)}
            canDecrease={!repsAtLimit(draft.reps, "down")}
            canIncrease={!repsAtLimit(draft.reps, "up")}
            onChange={(v) => onChange("reps", v)}
            onDecrease={() => onChange("reps", stepReps(draft.reps, "down"))}
            onIncrease={() => onChange("reps", stepReps(draft.reps, "up"))}
          />
        );
      case "distance":
        return (
          <NumberStepper
            {...placement("distance", below?.("distance"))}
            id={id("distance")}
            label={carryLabel ? `Distance (${draft.distanceUnit})` : "Distance"}
            unit={carryLabel ? undefined : draft.distanceUnit}
            value={draft.distance}
            inputMode="decimal"
            error={errors.distance}
            decreaseText={stepText("down", distanceStep)}
            increaseText={stepText("up", distanceStep)}
            decreaseLabel={stepName("down", distanceStepNamed, "distance", exerciseName)}
            increaseLabel={stepName("up", distanceStepNamed, "distance", exerciseName)}
            canDecrease={!distanceAtLimit(draft.distance, draft.distanceUnit, "down")}
            canIncrease={!distanceAtLimit(draft.distance, draft.distanceUnit, "up")}
            onChange={(v) => onChange("distance", v)}
            onDecrease={() => onChange("distance", stepDistance(draft.distance, draft.distanceUnit, "down"))}
            onIncrease={() => onChange("distance", stepDistance(draft.distance, draft.distanceUnit, "up"))}
          />
        );
      case "calories":
        return (
          <NumberStepper
            {...placement("calories")}
            id={id("calories")}
            label="Calories"
            unit="cal"
            value={draft.calories}
            inputMode="numeric"
            error={errors.calories}
            decreaseText={stepText("down", CALORIES_STEP)}
            increaseText={stepText("up", CALORIES_STEP)}
            decreaseLabel={stepName("down", CALORIES_STEP, "calories", exerciseName)}
            increaseLabel={stepName("up", CALORIES_STEP, "calories", exerciseName)}
            canDecrease={!caloriesAtLimit(draft.calories, "down")}
            canIncrease={!caloriesAtLimit(draft.calories, "up")}
            onChange={(v) => onChange("calories", v)}
            onDecrease={() => onChange("calories", stepCalories(draft.calories, "down"))}
            onIncrease={() => onChange("calories", stepCalories(draft.calories, "up"))}
          />
        );
      case "durationS": {
        // Two numeric fields, not "m:ss": a phone's numeric keypad has no colon (Spec 06.1 D10). A step rewrites both.
        const stepTo = (direction: StepDirection) => {
          const next = stepDuration(draft.minutes, draft.seconds, direction);
          onChange("minutes", next.minutes);
          onChange("seconds", next.seconds);
        };
        const durationStep = `${DURATION_STEP_S} s`;
        const timeAside = asideOf("durationS");
        const timeOnLabelLine = hasAside(timeAside);
        const frame = {
          decreaseText: stepText("down", durationStep),
          increaseText: stepText("up", durationStep),
          decreaseLabel: stepName("down", durationStep, "time", exerciseName),
          increaseLabel: stepName("up", durationStep, "time", exerciseName),
          canDecrease: !durationAtLimit(draft.minutes, draft.seconds, "down"),
          canIncrease: !durationAtLimit(draft.minutes, draft.seconds, "up"),
          onDecrease: () => stepTo("down"),
          onIncrease: () => stepTo("up"),
        };
        const durationErrors =
          errors.minutes || errors.seconds ? (
            <div className={styles.durationLine}>
              <div className={styles.durationPair}>
                {errors.minutes ? (
                  <p className={`${fieldStyles.error} ${styles.minutesCell}`} id={`${id("minutes")}-error`} role="alert">
                    {errors.minutes}
                  </p>
                ) : null}
                {errors.seconds ? (
                  <p className={`${fieldStyles.error} ${styles.secondsCell}`} id={`${id("seconds")}-error`} role="alert">
                    {errors.seconds}
                  </p>
                ) : null}
              </div>
            </div>
          ) : null;
        if (layout === "row") {
          // Spec 17.9 §5.2, option B: "Time" at the box's left, then Minutes "min" and Seconds "s" side by side, in the
          // one row between −5 s and +5 s. The group is named by "Time" as the stacked frame's is.
          const rowFigure = `${stepperStyles.input} ${stepperStyles.rowInput} ${styles.durationRowInput}`;
          return (
            <div role="group" aria-labelledby={id("duration-label")} className={`${styles.duration} ${stepperStyles.rowStepper}`} data-duration="">
              <StepperFrame {...frame}>
                <div className={stepperStyles.box} data-row-box="">
                  {/* Minor 1358: a label for Minutes, so a tap on "Time" focuses it as a tap on any other caption does; Minutes'
                      own aria-label still names it, and the group keeps "Time" through aria-labelledby. */}
                  <label className={stepperStyles.caption} id={id("duration-label")} htmlFor={id("minutes")}>
                    Time
                  </label>
                  <div className={styles.durationRowPair}>
                    <DurationInput name="minutes" label="Minutes" value={draft.minutes} error={errors.minutes} onChange={(v) => onChange("minutes", v)} id={id} className={rowFigure} />
                    <span className={stepperStyles.rowUnit} aria-hidden="true">
                      min
                    </span>
                    <DurationInput name="seconds" label="Seconds" value={draft.seconds} error={errors.seconds} onChange={(v) => onChange("seconds", v)} id={id} className={rowFigure} />
                    <span className={stepperStyles.rowUnit} aria-hidden="true">
                      s
                    </span>
                  </div>
                </div>
              </StepperFrame>
              {durationErrors}
            </div>
          );
        }
        return (
          // Minors 462, 463: the shape of every other stepper, a label above ("Time"), one row of − inputs +, and the
          // units under the figures ("min", "s") where a weight shows "lb". The row holds only the two inputs, so
          // −5 s / +5 s center on the figures by structure, and the two fields stay side by side down to 320 px (as
          // field labels, "Minutes" and "Seconds" were wider than the 44 px each field gets there), which keeps the
          // panel above the bar. The inputs keep "Minutes" and "Seconds" as their names. Minor 814: with the rest slot
          // beside "Time", the group is the − inputs + row instead, so the slot isn't read inside it.
          <div
            {...(timeOnLabelLine ? {} : { role: "group", "aria-labelledby": id("duration-label") })}
            className={`${fieldStyles.field} ${styles.duration}`}
            data-duration=""
          >
            {timeOnLabelLine ? (
              // Spec 17.14 AC7: the rest slot at the right end of "Time"'s line, as a stepper's Field draws it.
              <div className={fieldStyles.labelLine}>
                <span className={fieldStyles.label} id={id("duration-label")}>
                  Time
                </span>
                {timeAside}
              </div>
            ) : (
              <span className={fieldStyles.label} id={id("duration-label")}>
                Time
              </span>
            )}
            <StepperFrame {...frame} group={timeOnLabelLine ? { "aria-labelledby": id("duration-label") } : undefined}>
              <div className={styles.durationPair}>
                <DurationInput name="minutes" label="Minutes" value={draft.minutes} error={errors.minutes} onChange={(v) => onChange("minutes", v)} id={id} className={figure} />
                <DurationInput name="seconds" label="Seconds" value={draft.seconds} error={errors.seconds} onChange={(v) => onChange("seconds", v)} id={id} className={figure} />
              </div>
            </StepperFrame>
            <div className={styles.durationLine} aria-hidden="true">
              <div className={styles.durationPair}>
                <span className={styles.durationUnit}>min</span>
                <span className={styles.durationUnit}>s</span>
              </div>
            </div>
            {durationErrors}
          </div>
        );
      }
    }
  };
  return (
    <div className={`${styles.measures} ${styles.entryMeasures}`}>
      {visibleMeasures(modality).map((measure) => (
        <Fragment key={measure}>{control(measure)}</Fragment>
      ))}
    </div>
  );
}

/**
 * Spec 17.1 §6.4–§6.5, Spec 17.8 Phase B: a stepper for every measure (`StepperMeasures`).
 * Spec 17.7 Phase B: a Warm-up toggle and More in one row; More reveals set type and the units, scrolled clear of the bar.
 */
function EntryFields(props: Common & { exerciseName: string; logCount?: number | undefined; restSlot?: ReactNode; layout?: StepperLayout | undefined; leading?: ReactNode; moreExtra?: ReactNode }) {
  const { modality, draft, onChange, id, exerciseName, logCount = 0 } = props;
  // More is open for one log: a successful log closes it, so the next set's panel starts compact and 17.4's post-log
  // reveal can fit it above the bar (at 320 × 568 an open block could not). Minor 449: nothing else closes it (an Undo
  // restore, a re-seed after a correction, a delete or another device's set), so focus in its strips is never dropped.
  const [openFor, setOpenFor] = useState<number | null>(null);
  const optionsOpen = openFor === logCount;
  const revealed = useRef<HTMLDivElement>(null);
  // AC16: only an opening scrolls; a block already open on mount, or closing, doesn't. The scroller's padding is 17.4's
  // --session-bar-clearance, so "nearest" lands it above the bar.
  useEffect(() => {
    if (optionsOpen) revealed.current?.scrollIntoView?.({ block: "nearest" });
  }, [optionsOpen]);
  const measures = visibleMeasures(modality);
  return (
    <div className={styles.fields}>
      <StepperMeasures {...props} nameCarryUnit />
      <div className={props.leading === undefined ? styles.panelActions : `${styles.panelActions} ${styles.threeActions}`} data-panel-actions="">
        {props.leading}
        <WarmupToggle exerciseName={exerciseName} pressed={draft.setType === "warmup"} onToggle={() => onChange("setType", draft.setType === "warmup" ? "working" : "warmup")} />
        <Button variant="secondary" aria-expanded={optionsOpen} aria-label={`More set options for ${exerciseName}`} onClick={() => setOpenFor(optionsOpen ? null : logCount)}>
          More
        </Button>
      </div>
      {optionsOpen ? (
        <div className={styles.options} ref={revealed}>
          <SetTypeField {...props} />
          {measures.includes("weight") ? <UnitStrip measure="weight" draft={draft} onChange={onChange} id={id} /> : null}
          {measures.includes("distance") ? <UnitStrip measure="distance" draft={draft} onChange={onChange} id={id} /> : null}
          {props.moreExtra}
        </div>
      ) : null}
    </div>
  );
}
