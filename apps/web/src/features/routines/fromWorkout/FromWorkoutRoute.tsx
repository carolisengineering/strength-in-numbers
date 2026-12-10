import { routinePlanFromWorkout, WORKOUT_ROUTINE_OWN_NOTICE_CODES, type Exercise, type Routine, type WorkoutDetail, type WorkoutRoutineNotice } from "@sin/core";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useParams } from "react-router";

import { NotFound } from "../../../screens/NotFound";
import { monthDayText } from "../../../ui/dateText";
import { useReportedFailure } from "../../../observability/useReportedFailure";
import { InlineNotice } from "../../../ui/InlineNotice";
import { Screen } from "../../../ui/Screen";
import { useCatalog } from "../../catalog/useCatalog";
import { newestCopyOf } from "../../exercises/resolveExercise";
import { classifyWorkoutError } from "../../workouts/errors";
import { useWorkoutDetail } from "../../workouts/queries";
import { OTHER_EXERCISES_HEADING } from "../../workouts/sectionSegments";
import { LOAD_ONE_FAILED } from "../messages";
import { useRoutines } from "../queries";
import { RoutineEditor } from "../RoutineEditor";
import { BackToWorkouts } from "../RoutineScreenParts";
import type { Draft } from "../routineDraft";
import { draftFromWorkout } from "./draftFromWorkout";
import { freeRoutineName } from "../freeName";
import { FromWorkoutNotices } from "./FromWorkoutNotices";
import { fallbackRoutineName, FROM_WORKOUT_LOADING, TRY_AGAIN, WORKOUT_LOAD_FAILED } from "./messages";

/** Spec 10.9: `/app/workouts/routines/from-workout/:workoutId` — the routine editor pre-filled from a finished workout. */
export function FromWorkoutRoute() {
  const { workoutId = "" } = useParams();
  return <FromWorkoutLoader key={workoutId} workoutId={workoutId} />;
}

function Frame({ children }: { children: ReactNode }) {
  return (
    <Screen title="New routine" lead={<BackToWorkouts />}>
      {children}
    </Screen>
  );
}

interface EditorStartData {
  readonly draft: Draft;
  readonly notices: readonly WorkoutRoutineNotice[];
}

const fallbackNameFor = (localDate: string): string =>
  fallbackRoutineName(monthDayText(localDate, { withYear: Number(localDate.slice(0, 4)) !== new Date().getFullYear() }));

function startFrom(workout: WorkoutDetail, rows: readonly Exercise[], routines: readonly Routine[]): EditorStartData {
  const plan = routinePlanFromWorkout(
    workout,
    (exerciseId) => {
      const row = newestCopyOf(rows, exerciseId);
      return row === null ? null : { id: row.id, modality: row.modality, name: row.name };
    },
    { fallbackName: fallbackNameFor(workout.localDate), otherSectionName: OTHER_EXERCISES_HEADING },
  );
  const draft = draftFromWorkout(plan);
  const free = freeRoutineName(draft.name, routines.map((r) => r.name));
  // Minor 838: core cut nothing, but the free name did, to fit its " (2)".
  const notices = free.cut && !plan.notices.some((n) => n.code === "name-cut") ? withNameCut(plan.notices) : plan.notices;
  return { draft: { ...draft, name: free.name }, notices };
}

/**
 * This feature's own notices (`WORKOUT_ROUTINE_OWN_NOTICE_CODES`, minor 1166) first, then `name-cut`, where core puts
 * it: first of Spec 10.4's order.
 */
function withNameCut(notices: readonly WorkoutRoutineNotice[]): WorkoutRoutineNotice[] {
  const own = (n: WorkoutRoutineNotice) => (WORKOUT_ROUTINE_OWN_NOTICE_CODES as readonly string[]).includes(n.code);
  return [...notices.filter(own), { code: "name-cut" }, ...notices.filter((n) => !own(n))];
}

function FromWorkoutLoader({ workoutId }: { workoutId: string }) {
  const detail = useWorkoutDetail(workoutId);
  // This page asks for its own sync (forced: the store's five-minute "fresh" window does not count here) and waits
  // for the answer (AC6): a catalog that synced earlier in the visit may lack an exercise edited or deleted on another
  // device since.
  const { state: catalog, refresh } = useCatalog({ refresh: false });
  const routines = useRoutines();
  const [catalogAsked, setCatalogAsked] = useState(false);
  const askCatalog = useCallback(() => {
    setCatalogAsked(false);
    void refresh(true)
      .catch(() => undefined) // a failed sync is read from `catalog.status`
      .then(() => setCatalogAsked(true));
  }, [refresh]);
  useEffect(() => askCatalog(), [askCatalog]);

  // Built once, then kept: from here on the draft is the editor's, whatever the workout, the catalog or the list do
  // later (a refetch, a workout deleted on another device). Leaving is the editor's own guard.
  const [start, setStart] = useState<EditorStartData | null>(null);

  useReportedFailure(detail, "workouts", "load-workout");

  const workout = detail.data;
  // The workout as the server has it now: never a cached copy with its refresh still in flight, paused or failed.
  const workoutFresh = workout !== undefined && workout.endedAt !== null && detail.fetchStatus === "idle" && !detail.isError;
  const catalogFailed = catalogAsked && catalog.status === "error";
  const catalogSynced = catalogAsked && !catalogFailed && catalog.lastRefreshAt !== null;
  // The routines list only frees the name: wait for it, but a list that fails to load does not block the editor.
  const ready = start === null && workoutFresh && catalogSynced && !routines.isPending;
  useEffect(() => {
    if (ready && workout !== undefined) setStart(startFrom(workout, catalog.rows, routines.data ?? []));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when everything it reads has arrived
  }, [ready]);

  if (start !== null) {
    return <RoutineEditor key="from-workout" routine={null} initial={{ draft: start.draft, notices: <FromWorkoutNotices notices={start.notices} /> }} />;
  }

  const failure = detail.isError ? classifyWorkoutError(detail.error, { op: "load-workout" }) : null;
  if (failure?.kind === "not-found") return <NotFound />;
  // A failed read, or one the browser can't start (offline): say so, never an endless "Loading…".
  if (failure !== null || detail.fetchStatus === "paused") {
    return (
      <Frame>
        <InlineNotice tone="error" requestId={failure?.requestId ?? null} actionLabel={TRY_AGAIN} onAction={() => void detail.refetch()}>
          {WORKOUT_LOAD_FAILED}
        </InlineNotice>
      </Frame>
    );
  }
  // Only a finished workout can be saved as a routine (the menu offers it nowhere else).
  if (workout !== undefined && workout.endedAt === null) return <NotFound />;
  if (catalogFailed) {
    return (
      <Frame>
        <InlineNotice tone="error" actionLabel="Retry" onAction={askCatalog}>
          {LOAD_ONE_FAILED}
        </InlineNotice>
      </Frame>
    );
  }
  return (
    <Frame>
      <p role="status">{FROM_WORKOUT_LOADING}</p>
    </Frame>
  );
}
