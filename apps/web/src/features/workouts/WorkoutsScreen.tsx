import { useCallback, useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate } from "react-router";

import { InlineNotice } from "../../ui/InlineNotice";
import { usePane } from "../../ui/paneContext";
import { Screen } from "../../ui/Screen";
import { Spinner } from "../../ui/Spinner";
import { ActiveSession } from "./ActiveSession";
import { onActiveWorkoutRead } from "./onActiveWorkoutRead";
import { WORKOUT_KEYS, useActiveWorkout } from "./queries";
import { RoutinesSection } from "../routines/RoutinesSection";
import { StartWorkout } from "./StartWorkout";
import { GoneWorkoutCard } from "./GoneWorkoutCard";
import { LandedLine } from "./LandedLine";
import { isOwnNotFound } from "./outbox/finish";
import { useLandedStore } from "./outbox/LandedStoreContext";
import { leaveLanded } from "./useLandedLeave";
import { WaitingFinishCard } from "./WaitingFinishCard";
import { useWaitingFinish } from "./useWaitingFinish";
import { useFinishTap } from "./finishTap";
import { isLaterRead, markOf, useWorkoutsNotices, type ReadMark } from "./workoutsNotices";
import { useDraftStores } from "./drafts/DraftStoreContext";
import { useRestStores } from "./useRestTimer";
import { track } from "../../observability/track";
import { useReportedFailure } from "../../observability/useReportedFailure";
import type { WorkoutDetail } from "@sin/core";
import { onActiveChangedElsewhere } from "./crossTab";

export const GONE_NOTICE = "That workout was already finished or removed.";
export const REFRESH_FAILED_NOTICE = "Couldn't refresh your workout — showing the last copy we have.";
export const RESUMED_NOTICE = "You already had a workout in progress — resumed it.";

export const ROUTINE_GONE_NOTICE = "That routine no longer exists";
export const ROUTINE_NOT_APPLIED_NOTICE = "You already had a workout in progress — resumed it. The routine wasn't applied.";

/**
 * Spec 10.0 AC23 / D16: the preview hands a one-time notice to this screen through router state. Spec 17.12 AC26:
 * `startEmpty` asks the list pane's Start to begin once it has left an open routine (the editor's leave guard may stop that navigation first).
 */
export interface WorkoutsLocationState {
  readonly notice?: "routine-gone" | "routine-not-applied";
  readonly startEmpty?: true;
  /** Minor 673: which Start tap made the `startEmpty` entry, so only that tap starts on arrival. */
  readonly startTap?: string;
}

type LocationNotice = NonNullable<WorkoutsLocationState["notice"]>;

const LOCATION_NOTICES: Record<LocationNotice, string> = {
  "routine-gone": ROUTINE_GONE_NOTICE,
  "routine-not-applied": ROUTINE_NOT_APPLIED_NOTICE,
};

function noticeFromLocation(state: unknown): string | null {
  if (typeof state !== "object" || state === null) return null;
  const notice = (state as Record<string, unknown>)["notice"];
  return typeof notice === "string" && Object.hasOwn(LOCATION_NOTICES, notice)
    ? LOCATION_NOTICES[notice as LocationNotice]
    : null;
}

/**
 * `/app/workouts` (Spec 06.1 §5.1): asks the server for the in-progress workout on every mount and
 * focus, and shows the Start screen when there is none (a 404 is data, not an error — D1). It owns the
 * one-line notice that survives a change of screen (the "gone" and "resumed" messages).
 */
export function WorkoutsScreen() {
  // Minor 669: in the list pane the routines layout has just read it, so a mount there doesn't read it again. On a phone
  // the one observer stays mounted across a finish, as here. `RoutinePreview`'s observer mounts with the layout's and
  // shares its request, so it stays.
  const { slot } = usePane();
  const active = useActiveWorkout({ refetchOnMount: slot === "list" ? false : "always" });
  const landed = useLandedStore();
  // Spec 06.7 AC26, AC30: a finish op in the outbox decides first, from storage, before (and without) the active read.
  const finishing = useWaitingFinish();
  // A Finish tap in progress on this screen keeps ActiveSession: the tap opens the summary itself.
  const tapping = useFinishTap();
  const queryClient = useQueryClient();
  const location = useLocation();
  const navigate = useNavigate();
  // At desktop widths the routines layout shares these across the screen's moves between panes (code review #1).
  const { notice, setNotice, gone: goneWorkout, setGone, suspect, setSuspect } = useWorkoutsNotices(() => noticeFromLocation(location.state));
  const drafts = useDraftStores();
  const restStores = useRestStores();
  // Spec 17.12 AC26: beside a routine this screen stays mounted across navigation, so a notice handed over later (the
  // preview's "gone") arrives on a new location rather than at mount. Only a location that holds one
  // sets it; any other navigation leaves the line as it is.
  const locationNotice = noticeFromLocation(location.state);
  useEffect(() => {
    if (locationNotice === null) return;
    setNotice(locationNotice);
    setGone(null);
    // Read once, then taken out of the entry (keeping anything else it holds), so a Back into it — after a summary's
    // delete goes Back (minor 696), or a plain Back — or a reload never says it again.
    const rest: Record<string, unknown> = { ...(location.state as Record<string, unknown>) };
    delete rest["notice"];
    void navigate(`${location.pathname}${location.search}`, { replace: true, state: Object.keys(rest).length > 0 ? rest : null });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per location: the key is the event, not the text
  }, [location.key]);
  // `goneWorkout` is the workout a write reported gone (§5.8). What to say about it is derived from what the refetch
  // finds, not decided up front: the API answers 404 for a set or exercise that vanished while the
  // workout itself is fine, and "already finished or removed" would then be false. Until the read lands, the cache
  // still shows the workout reported gone, so nothing is said yet (#442); a landed read of no workout, or another one,
  // says `GONE_NOTICE`.
  // Minor 1338: marks and reads are compared by the query and its update count (`isLaterRead`), never by a timestamp.
  const activeQuery = useCallback(
    () => queryClient.getQueryCache().find({ queryKey: WORKOUT_KEYS.active, exact: true }),
    [queryClient],
  );
  const markGone = useCallback(
    (workoutId: string, options: { refetched?: boolean; unconfirmed?: boolean } = {}) => {
      if (options.unconfirmed) {
        // BL-35: the session couldn't check. Say nothing now; the next read that lands decides (the effect below).
        // A paused read (offline) runs on reconnect.
        setSuspect({ id: workoutId, since: markOf(activeQuery()) });
        void queryClient.invalidateQueries({ queryKey: WORKOUT_KEYS.active });
        return;
      }
      setSuspect(null);
      setGone({ id: workoutId, since: markOf(activeQuery()) });
      if (!options.refetched) void queryClient.invalidateQueries({ queryKey: WORKOUT_KEYS.active });
    },
    [queryClient, activeQuery, setGone, setSuspect],
  );

  // Spec 06.6 AC20: another tab started, discarded or reshaped the workout, and this tab is about to re-read it. The
  // workout shown here is a suspect until that read lands: gone, and the read says "already finished or removed", as
  // the session's own gone path would; still live, and nothing is said.
  useEffect(
    () =>
      onActiveChangedElsewhere(queryClient, () => {
        const shown = queryClient.getQueryData<WorkoutDetail | null>(WORKOUT_KEYS.active);
        if (shown) setSuspect({ id: shown.id, since: markOf(activeQuery()), elsewhere: true });
      }),
    [queryClient, activeQuery, setSuspect],
  );

  // BL-35: an unconfirmed gone is settled by the first `/active` read that lands after it. The same workout still live:
  // forget it. No workout, or another one: the gone path the session would have run (drafts and rest cleared, the
  // "already finished or removed" notice).
  // `active.dataUpdatedAt` is only the trigger (it changes on every read, even with the clock set back); it is never compared.
  useEffect(() => {
    if (suspect === null || active.status !== "success") return;
    const read = markOf(activeQuery());
    if (!isLaterRead(read, suspect.since, read.query)) return;
    setSuspect(null);
    if (active.data?.id === suspect.id) return;
    drafts?.clearWorkout(suspect.id);
    restStores?.clearWorkout(suspect.id);
    if (!suspect.elsewhere) track("workout_conflict", { kind: "gone" });
    setGone({ id: suspect.id, since: read });
  }, [suspect, active.status, active.dataUpdatedAt, active.data, activeQuery, drafts, restStores, setSuspect, setGone]);

  // Minor 1085: a read that landed from the server after the hand-back and still shows the workout means the hand-back
  // didn't take (a `409 workout-finished` the server then reads live); forget it, so a later Discard doesn't say
  // "already finished or removed". Only a server read decides, as in `watchLandedReads`: a cache write (`setQueryData`,
  // a `success` marked `manual`) still shows the workout while the read is out, or after a write canceled that read
  // (`guardReads`), and must not (final review).
  // The read can land before the render that sets `gone` commits, so every server read is noted from mount.
  const [serverRead, setServerRead] = useState<{ mark: ReadMark; id: string | null } | null>(null);
  useEffect(
    () =>
      onActiveWorkoutRead(queryClient, (read, query) => {
        setServerRead({ mark: markOf(query), id: read?.id ?? null });
      }),
    [queryClient],
  );
  useEffect(() => {
    if (goneWorkout === null || serverRead === null) return;
    if (!isLaterRead(serverRead.mark, goneWorkout.since, activeQuery() ?? null)) return;
    if (serverRead.id === goneWorkout.id) setGone(null);
  }, [goneWorkout, serverRead, activeQuery, setGone]);

  const goneNotice = goneWorkout === null || active.data?.id === goneWorkout.id ? null : GONE_NOTICE;
  const shownNotice = goneNotice ?? notice;

  // Clears the state the notice is derived from, so a banner clearing later cannot bring it back. Minor 1084: only
  // while the gone notice is the one shown; Dismiss on another notice ("resumed") must not cancel the gone notice
  // still to come, nor the suspect's check.
  const dismissNotice = useCallback(() => {
    setNotice(null);
    if (goneNotice === null) return;
    setGone(null);
    setSuspect(null);
  }, [goneNotice, setNotice, setGone, setSuspect]);

  const { requestId: activeRequestId } = useReportedFailure(active, "workouts", "load-active");

  const waitingCard = finishing.waiting && finishing.op !== undefined && finishing.op !== null && finishing.op.workoutId !== tapping;
  // A refused finish whose workout the server no longer has live is gone (AC30); still live, it reopens (AC29).
  const refused = finishing.failed ? finishing.op : null;
  // A 404 counts only when it was the finish's own answer: a finish blocked by a write that got a 404 inherits the
  // status (`blockedBy`), and that workout is still live (code review).
  const ownNotFound = isOwnNotFound(refused?.failure);
  const gone =
    refused !== null && (ownNotFound || (!active.isPending && active.data !== undefined && active.data?.id !== refused.workoutId));
  // Spec 06.7 AC27 (minors 636, 668): the session, the waiting card or the gone card replacing Start on the same path is
  // leaving the saved line (a start here, or one from another device), so Start coming back never shows it again. A
  // spinner or an error branch is not leaving.
  const replacesStart = waitingCard || (refused !== null && gone) || (!active.isPending && active.data !== undefined && active.data !== null);
  useEffect(() => {
    if (replacesStart && landed) leaveLanded(landed);
  }, [replacesStart, landed]);

  if (waitingCard && finishing.op) {
    return (
      <Screen title="Workouts" hideTitle>
        <WaitingFinishCard op={finishing.op} />
      </Screen>
    );
  }
  if (refused !== null && gone) {
    return (
      <Screen title="Workouts" hideTitle>
        <GoneWorkoutCard workoutId={refused.workoutId} />
      </Screen>
    );
  }

  if (active.isPending) return <Spinner label="Loading your workout…" />;

  // Only a failure with nothing to show is a screen of its own. A background refetch that fails (a
  // phone back from another app on a flaky connection) leaves the last good copy in `data`; replacing
  // the session with an error would unmount it and discard every unlogged draft.
  if (active.isError && active.data === undefined) {
    return (
      <Screen title="Workouts" hideTitle>
        <InlineNotice tone="error" requestId={activeRequestId} actionLabel="Try again" onAction={() => void active.refetch()}>
          Couldn't load your workout.
        </InlineNotice>
      </Screen>
    );
  }

  if (active.data === null) {
    return (
      <StartWorkout
        lead={<LandedLine />}
        notice={shownNotice}
        onDismissNotice={dismissNotice}
        onStarted={(resumed) => {
          // Spec 17.12 AC26: a started workout turns the panes off by itself, and the session's screen is a new
          // instance; at desktop widths these notices are the routines layout's, so it reads "resumed" there. Minor
          // 666: nothing navigates, so a lifter who left before a slow start landed stays where they went.
          setGone(null);
          setSuspect(null);
          setNotice(resumed ? RESUMED_NOTICE : null);
        }}
      >
        <RoutinesSection />
      </StartWorkout>
    );
  }

  const workoutId = active.data.id;
  return (
    <ActiveSession
      workout={active.data}
      notice={active.isError ? REFRESH_FAILED_NOTICE : shownNotice}
      // The refresh-failed line reflects live state and clears itself when a refetch succeeds.
      {...(active.isError ? {} : { onDismissNotice: dismissNotice })}
      onGone={(options) => markGone(workoutId, options)}
    />
  );
}
