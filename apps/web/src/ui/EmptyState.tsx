import { Link, type To } from "react-router";

import styles from "./EmptyState.module.css";

/** A list with nothing in it yet: one sentence, then a link to where to go next (History, Records). */
export function EmptyState({ text, to, linkText }: { text: string; to: To; linkText: string }) {
  return (
    <div className={styles.empty}>
      <p>{text}</p>
      <Link className={styles.emptyLink} to={to}>
        {linkText}
      </Link>
    </div>
  );
}
