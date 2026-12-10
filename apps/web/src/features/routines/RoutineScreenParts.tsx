import { BackLink } from "../../ui/BackLink";
import { Screen } from "../../ui/Screen";
import { ROUTINE_GONE } from "./messages";
import { WORKOUTS_PATH } from "./paths";
// The preview's stylesheet, so the gone state's class and markup stay the preview's (minor 1017).
import styles from "./RoutinePreview.module.css";

export function RoutineGone() {
  return (
    <Screen title="Routine" lead={<BackToWorkouts />}>
      <p className={styles.status}>{ROUTINE_GONE}</p>
    </Screen>
  );
}

/** Leads every preview and editor load state, above the `<h1>` (#98): reachable without scrolling past the exercises. */
export function BackToWorkouts() {
  return <BackLink to={WORKOUTS_PATH} label="Back to Workouts" />;
}
