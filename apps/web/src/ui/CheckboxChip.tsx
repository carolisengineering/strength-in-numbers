import type { InputHTMLAttributes, ReactNode, Ref } from "react";

import styles from "./RadioChip.module.css";

export type CheckboxChipProps = Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "className"> & {
  ref?: Ref<HTMLInputElement>;
  children: ReactNode;
};

/**
 * Minor 552: a labeled native checkbox drawn on `RadioChip`'s chip (44 px, a long name wraps inside it, the checked one
 * outlined, a disabled one muted). Every prop but `children` goes on the input; `type` comes after the spread (minor 545).
 */
export function CheckboxChip({ children, ref, ...input }: CheckboxChipProps) {
  return (
    <label className={styles.chip}>
      <input ref={ref} {...input} type="checkbox" />
      {children}
    </label>
  );
}
