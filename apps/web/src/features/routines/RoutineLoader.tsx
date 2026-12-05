import { useEffect, type ReactNode } from "react";
import type { Routine } from "@sin/core";
import { InlineNotice } from "../../ui/InlineNotice";
import { Screen } from "../../ui/Screen";
import { LOAD_ONE_FAILED } from "./messages";
import type { RoutineLookup } from "./queries";
import { reportRoutineUnexpected } from "./reportRoutine";
import { classifyRoutineError } from "./routineErrors";
// RoutinePreview.tsx imports this file too: the cycle is safe, because each name is used only while rendering.
import { BackToWorkouts, RoutineGone } from "./RoutinePreview";

export function LoadingRoutine({ title, className }: { title: string; className?: string }) {
  return (
    <Screen title={title} lead={<BackToWorkouts />}>
      <p role="status" className={className}>
        Loading routine…
      </p>
    </Screen>
  );
}

/**
 * A routine read's pending, gone and failed states, then `children(routine)` (Spec 10.0 AC25): the edit and duplicate
 * routes and, since refactor PR 15, the preview, which passes its muted `statusClassName` and checks Keep's 404 first.
 * The caller makes the read (`useRoutine(id, { suspend })`) and passes its `lookup`. A failed load is reported once.
 */
export function RoutineLoader({
  lookup,
  title,
  statusClassName,
  children,
}: {
  lookup: RoutineLookup;
  title: string;
  statusClassName?: string;
  children: (routine: Routine) => ReactNode;
}) {
  const error = lookup.status === "error" ? lookup.error : null;
  useEffect(() => {
    if (error) reportRoutineUnexpected("load-routine", error);
  }, [error]);
  if (lookup.status === "pending") return <LoadingRoutine title={title} {...(statusClassName === undefined ? {} : { className: statusClassName })} />;
  if (lookup.status === "not-found") return <RoutineGone />;
  if (lookup.status === "error") {
    return (
      <Screen title={title} lead={<BackToWorkouts />}>
        <InlineNotice tone="error" requestId={classifyRoutineError(lookup.error).requestId} actionLabel="Retry" onAction={lookup.retry}>
          {LOAD_ONE_FAILED}
        </InlineNotice>
      </Screen>
    );
  }
  return children(lookup.routine);
}
