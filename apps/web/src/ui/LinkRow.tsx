import type { ReactNode, Ref } from "react";
import { Link, type To } from "react-router";

import styles from "./LinkRow.module.css";
import selection from "./selectedRow.module.css";

export interface LinkRowProps {
  to: To;
  /** Router state for the page it opens (the Records list's `FROM_RECORDS`, History's summary entry). */
  state?: unknown;
  /** The open row beside a list pane (Spec 17.12): the selected look plus `aria-current="page"`. */
  selected: boolean;
  ref?: Ref<HTMLAnchorElement>;
  /** The row's lines; the caller marks its title line `data-row-title`. */
  children: ReactNode;
}

/** A list row that is one link, the whole row its tap target (History, All exercises, Records). */
export function LinkRow({ to, state, selected, ref, children }: LinkRowProps) {
  return (
    <Link
      ref={ref}
      className={selected ? `${styles.row} ${selection.selected}` : styles.row}
      to={to}
      state={state}
      aria-current={selected ? "page" : undefined}
    >
      {children}
    </Link>
  );
}
