import type { Ref } from "react";
import { Link, type LinkProps } from "react-router";

import styles from "./Button.module.css";

export type ButtonLinkProps = LinkProps & { ref?: Ref<HTMLAnchorElement> };

/**
 * A router `Link` drawn as the secondary `Button`, from Button's own classes (minor 824): a navigation that sits
 * beside buttons (the routine preview's Go to your workout, Edit and Duplicate). "New routine" / "New from text"
 * keep their own look (owner, 2026-12-06). `data-variant` matches `Button`'s, so a test can tell the variant.
 */
export function ButtonLink({ className, ref, ...rest }: ButtonLinkProps) {
  const classes = [styles.button, styles.secondary, styles.link, className ?? ""].filter(Boolean).join(" ");
  return <Link {...rest} ref={ref} className={classes} data-variant="secondary" />;
}
