import type { ReactNode } from "react";

import styles from "./RowList.module.css";

/** A plain vertical list of rows (History, All exercises, Records, a record's rows). */
export function RowList({ label, id, children }: { label?: string; id?: string; children: ReactNode }) {
  return (
    <ul className={styles.list} aria-label={label} id={id}>
      {children}
    </ul>
  );
}
