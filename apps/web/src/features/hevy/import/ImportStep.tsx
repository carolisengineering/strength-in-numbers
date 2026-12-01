import type { ReactNode, Ref } from "react";
import styles from "./ImportScreen.module.css";

/**
 * The frame every Hevy import step draws: a section named by its heading, the heading focusable (the step's focus
 * moves to it on a step change, through `headingRef`), then the step's body. `before` sits ahead of the heading
 * (the preflight's stale-records banner).
 */
export function ImportStep({
  title,
  headingRef,
  before,
  children,
}: {
  title: ReactNode;
  headingRef: Ref<HTMLHeadingElement>;
  before?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className={styles.step} aria-labelledby="hevy-import-step">
      {before}
      <h2 className={styles.stepTitle} id="hevy-import-step" ref={headingRef} tabIndex={-1}>
        {title}
      </h2>
      {children}
    </section>
  );
}
