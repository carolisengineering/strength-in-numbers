import { routinePlanFromWorkout, type Exercise, type Routine, type WorkoutDetail } from "@sin/core";
import { useEffect, useState } from "react";
import { useParams } from "react-router";

import { NotFound } from "../../../screens/NotFound";
import { monthDayText } from "../../../ui/dateText";
import { InlineNotice } from "../../../ui/InlineNotice";
import { Screen } from "../../../ui/Screen";
import { useCatalog } from "../../catalog/useCatalog";
import { newestCopyOf } from "../../exercises/resolveExercise";
import { classifyWorkoutError } from "../../workouts/errors";
import { useWorkoutDetail } from "../../workouts/queries";
import { reportUnexpected } from "../../workouts/reportUnexpected";
import { OTHER_EXERCISES_HEADING } from "../../workouts/sectionSegments";
import { LOAD_ONE_FAILED } from "../messages";
import { useRoutines } from "../queries";
import { RoutineEditor } from "../RoutineEditor";
import { BackToWorkouts } from "../RoutinePreview";
import { draftFromWorkout } from "./draftFromWorkout";
import { freeRoutineName } from "./freeName";
import { FromWorkoutNotices } from "./FromWorkoutNotices";
import { fallbackRoutineName, FROM_WORKOUT_LOADING } from "./messages";

/** Spec 10.9: `/app/workouts/routines/from-workout/:workoutId` — the routine editor pre-filled from a finished workout. */
export function FromWorkoutRoute() {
  const { workoutId = "" } = useParams();
  return <FromWorkoutLoader key={workoutId} workoutId={workoutId} />;
}

function Frame({ children }: { children: React.ReactNode }) {
  return (
    <Screen title="New routine" lead={<BackToWorkouts />}>
      {children}
    </Screen>
  );
}

function FromWorkoutLoader({ workoutId }: { workoutId: string }) {
  const detail = useWorkoutDetail(workoutId);
  const { state: catalog, refresh } = useCatalog();
  const routines = useRoutines();

  useEffect(() => {
    if (detail.error) reportUnexpected("load-workout", detail.error);
  }, [detail.error]);

  if (detail.isPending) return <Loading />;
  const failure = detail.isError ? classifyWorkoutError(detail.error, { op: "load-workout" }) : null;
  if (failure?.kind === "not-found") return <NotFound />;
  const workout = detail.data;
  if (workout === undefined) {
    return (
      <Frame>
        <InlineNotice tone="error" requestId={failure?.requestId ?? null} actionLabel="Retry" onAction={() => void detail.refetch()}>
          {LOAD_ONE_FAILED}
        </InlineNotice>
      </Frame>
    );
  }
  // Only a finished workout can be saved as a routine (the menu offers it nowhere else).
  if (workout.endedAt === null) return <NotFound />;

  // AC6: an exercise is called missing only against a catalog that has synced since this page loaded.
  const synced = catalog.lastRefreshAt !== null;
  if (!synced && catalog.status === "error") {
    return (
      <Frame>
        <InlineNotice tone="error" actionLabel="Retry" onAction={() => void refresh()}>
          {LOAD_ONE_FAILED}
        </InlineNotice>
      </Frame>
    );
  }
  // The routines list only frees the name: wait for it, but a list that fails to load does not block the editor.
  if (!synced || routines.isPending) return <Loading />;

  return <FromWorkoutEditor workout={workout} rows={catalog.rows} routines={routines.data ?? []} />;
}

function Loading() {
  return (
    <Frame>
      <p role="status">{FROM_WORKOUT_LOADING}</p>
    </Frame>
  );
}

const fallbackNameFor = (localDate: string): string =>
  fallbackRoutineName(monthDayText(localDate, { withYear: Number(localDate.slice(0, 4)) !== new Date().getFullYear() }));

function FromWorkoutEditor({ workout, rows, routines }: { workout: WorkoutDetail; rows: readonly Exercise[]; routines: readonly Routine[] }) {
  // Built once per arrival: the draft is the editor's from here on, whatever the catalog or the workout do later.
  const [start] = useState(() => {
    const plan = routinePlanFromWorkout(
      workout,
      (exerciseId) => {
        const row = newestCopyOf(rows, exerciseId);
        return row === null ? null : { id: row.id, modality: row.modality };
      },
      { fallbackName: fallbackNameFor(workout.localDate), otherSectionName: OTHER_EXERCISES_HEADING },
    );
    const draft = draftFromWorkout(plan);
    return { draft: { ...draft, name: freeRoutineName(draft.name, routines.map((r) => r.name)) }, notices: plan.notices };
  });
  return <RoutineEditor key="from-workout" routine={null} initial={{ draft: start.draft, notices: <FromWorkoutNotices notices={start.notices} /> }} />;
}
