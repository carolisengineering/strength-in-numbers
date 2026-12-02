import { useId, type ReactNode } from "react";

import styles from "./CheckboxSetting.module.css";

export interface CheckboxSettingProps {
  label: ReactNode;
  hint: ReactNode;
  checked: boolean;
  disabled?: boolean;
  onChange: () => void;
}

/**
 * One per-device checkbox setting (refactor PR 7b): Profile's "Keep screen on during workouts" (#108) and the Hevy
 * screen's auto-push (Spec 20.2 AC23). The label wraps the box, so the whole row is the tap target, and the hint
 * describes it. Each caller keeps its own state, copy and conditions.
 */
export function CheckboxSetting({ label, hint, checked, disabled, onChange }: CheckboxSettingProps) {
  const hintId = useId();
  return (
    <div className={styles.setting}>
      <label className={styles.row}>
        <input type="checkbox" className={styles.box} checked={checked} disabled={disabled} aria-describedby={hintId} onChange={onChange} />
        <span>{label}</span>
      </label>
      <p id={hintId} className={styles.hint}>
        {hint}
      </p>
    </div>
  );
}
