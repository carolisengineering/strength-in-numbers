import type { ComponentType } from "react";

import { EXERCISES_PATH } from "../features/exercises/paths";
import {
  ChartIcon,
  ClockIcon,
  DumbbellIcon,
  PersonIcon,
  type IconProps,
} from "../ui/icons";

export interface NavItem {
  /** Absolute route path under the shell. */
  readonly to: string;
  readonly label: string;
  readonly icon: ComponentType<IconProps>;
}

/**
 * The bottom-nav registry (Spec 04.1 §3 / §5 / §6.6). Order is display order.
 */
export const NAV_ITEMS: readonly NavItem[] = [
  { to: "/app/workouts", label: "Workouts", icon: DumbbellIcon },
  { to: "/app/history", label: "History", icon: ClockIcon },
  { to: EXERCISES_PATH, label: "Exercises", icon: ChartIcon },
  { to: "/app/profile", label: "Profile", icon: PersonIcon },
];

/** The nav item whose section contains `pathname`, if any. */
export function navItemFor(pathname: string): NavItem | undefined {
  return NAV_ITEMS.find(
    (item) => pathname === item.to || pathname.startsWith(`${item.to}/`),
  );
}
