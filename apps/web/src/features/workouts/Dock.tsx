import type { ReactNode } from "react";

import styles from "./Dock.module.css";

/**
 * Spec 17.9 D1, AC3, AC5: the docked set panel, drawn into the app shell's dock slot. The current exercise's panel
 * (`EntryRow`) first, then the session bar (status line, Undo, Log); `panel` is null when there is no exercise (only
 * the bar shows, AC11). `form` is the dock mode, for the compact layout (§5.1).
 */
export function Dock({ form, panel, bar }: { form: "full" | "compact"; panel: ReactNode; bar: ReactNode }) {
  return (
    // Minor 1356: a region, so a screen reader's landmark list can jump to the set being logged and its Log button.
    <section className={styles.dock} data-dock={form} aria-label="Current set">
      {panel === null ? null : <div className={styles.panel}>{panel}</div>}
      {bar}
    </section>
  );
}
