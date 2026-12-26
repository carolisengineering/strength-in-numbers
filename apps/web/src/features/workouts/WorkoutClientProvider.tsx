import { useEffect, useMemo, type ReactNode } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { WorkoutDetail } from "@sin/core";
import { ApiError } from "../../api";
import { useApi } from "../../auth/useApi";
import { localStorageAdapter, type StorageAdapter } from "../../storage/storage";
import { useTabs } from "../../storage/TabsContext";
import { applyEditedCaches } from "../records/cache";
import { withSetRemoved } from "./cache";
import { createDraftStores } from "./drafts/draftStore";
import { applyLandedCaches, createFinishLanding } from "./finishLanding";
import { announceActiveChanged, CROSS_TAB_ACTIVE, notifyActiveChangedElsewhere, registerCrossTab } from "./crossTab";
import { isFinishTapping } from "./finishTap";
import { watchLandedReads } from "./landedReads";
import { createLandedStore } from "./outbox/landedStore";
import { LandedStoreContext } from "./outbox/LandedStoreContext";
import { viewing } from "./summaryViewing";
import { DraftStoresContext } from "./drafts/DraftStoreContext";
import { createRestStores } from "./restStore";
import { RestStoresContext } from "./useRestTimer";
import { createOutbox, type Outbox } from "./outbox/outbox";
import { OutboxContext } from "./outbox/OutboxContext";
import { isSectionOp, type OutboxOp } from "./outbox/ops";
import { project } from "./outbox/project";
import { parseTabMessage, type TabOutcome } from "./outbox/tabMessages";
import { createQueuedWorkoutClient } from "./outbox/queuedWorkoutClient";
import { EditWorkoutClientContext, WORKOUT_KEYS, WorkoutClientContext } from "./queries";
import { reportRefusedFinish, reportUnexpected } from "./reportUnexpected";
import { useLandedLeave } from "./useLandedLeave";
import { applyNoteSynced, applySectionSynced, applySynced } from "./syncedWrites";
import { createWorkoutClient } from "./workoutClient";

const REPORT_OP = { create: "create-set", update: "update-set", delete: "delete-set", note: "update-note", round: "log-result", result: "log-result" } as const;

/**
 * Spec 18.0 AC24: an op that landed on a workout that is not the cached active one (finished on another
 * device; 07.4 applies it and recomputes records) changed a finished workout: refresh what shows it.
 * With no `/active` in the cache (a reload onto History or Progress) only a cached finished detail
 * proves the workout is finished; otherwise the op is taken to be the live one's, and History keeps its
 * page until its own next read.
 */
function refreshFinishedElsewhere(queryClient: QueryClient, workoutId: string): void {
  const active = queryClient.getQueryData<WorkoutDetail | null>(WORKOUT_KEYS.active);
  if (active === undefined) {
    if (!queryClient.getQueryData<WorkoutDetail>(WORKOUT_KEYS.detail(workoutId))?.endedAt) return;
  } else if (active?.id === workoutId) return;
  applyEditedCaches(queryClient);
  void queryClient.invalidateQueries({ queryKey: WORKOUT_KEYS.detail(workoutId) });
}

/** The `/active` re-read `onFailed` asks for: a delete's or create's row needs the server's copy back, and so does a 404. */
function needsActiveReread(op: OutboxOp, status: number | undefined): boolean {
  return op.kind === "delete" || op.kind === "create" || status === 404;
}

/** A discarded create's row goes at once; a discarded edit or delete needs the server's copy back. */
function applyDiscarded(queryClient: QueryClient, ops: readonly OutboxOp[]): void {
  queryClient.setQueryData<WorkoutDetail | null>(WORKOUT_KEYS.active, (d) =>
    ops.reduce<WorkoutDetail | null | undefined>(
      (acc, op) => (acc && op.kind === "create" ? withSetRemoved(acc, op.target.clientGeneratedId) : acc),
      d,
    ),
  );
  if (ops.some((op) => op.kind !== "create")) void queryClient.invalidateQueries({ queryKey: WORKOUT_KEYS.active });
}

export interface WorkoutClientProviderProps {
  /** `Me.id`: the outbox only sends ops this user queued (Spec 06.2 AC8, D12). */
  userId: string;
  /** Defaults to `localStorageAdapter()`; tests pass an in-memory adapter. */
  storage?: StorageAdapter;
  children: ReactNode;
}

/** Supplies the queue-backed `WorkoutClient` and its outbox (Spec 06.2 §6.5). */
export function WorkoutClientProvider({ userId, storage, children }: WorkoutClientProviderProps) {
  const api = useApi();
  const queryClient = useQueryClient();
  const tabs = useTabs();
  // `rest` inside the memo is the REST client; the memo's returned `rest` is the rest-timer stores.
  const { outbox, client, editClient, drafts, rest, landed, channel } = useMemo(() => {
    const adapter = storage ?? localStorageAdapter();
    const rest = createWorkoutClient(api);
    const drafts = createDraftStores(adapter, userId);
    const restTimers = createRestStores(adapter, userId, undefined, tabs?.externalWrites);
    const finishWaits = new Set<string>();
    const landed = createLandedStore({ storage: adapter, userId });
    const channel = tabs?.channel(`sin:workouts:${userId}`) ?? null;
    const outbox: Outbox = createOutbox({
      storage: adapter,
      rest,
      userId,
      // Spec 06.6: without either API, `null` keeps 06.2's guard (§6.7).
      locks: tabs?.locks ?? null,
      channel,
      ...(tabs?.externalWrites ? { externalWrites: tabs.externalWrites } : {}),
      activeWorkoutId: () => {
        const active = queryClient.getQueryData<WorkoutDetail | null>(WORKOUT_KEYS.active);
        return active === undefined || active === null ? active : active.id;
      },
      onSynced: (op, row) => {
        applySynced(queryClient, outbox, op, row);
        refreshFinishedElsewhere(queryClient, op.workoutId);
      },
      onNoteSynced: (op, exercise) => {
        applyNoteSynced(queryClient, outbox, op, exercise);
        refreshFinishedElsewhere(queryClient, op.workoutId);
      },
      onSectionSynced: (op, section, gone) => {
        applySectionSynced(queryClient, outbox, op, section, gone);
        refreshFinishedElsewhere(queryClient, op.workoutId);
      },
      onFailed: (op, error) => {
        reportUnexpected(REPORT_OP[op.kind], error);
        // A delete's optimistic removal took the row out of the cache, and only a read brings it back to be marked
        // under the failed op (Spec 17.5 AC6). A rejected create fails the delete queued behind it without naming it here.
        // BL-35: a 404 for an exercise removed where this tab didn't see it (another device, a reload mid-send) is let go
        // by the read asked for here, or by any later one that lands from the server first (`watchLandedReads`, #411).
        if (needsActiveReread(op, error instanceof ApiError ? error.status : undefined)) void queryClient.invalidateQueries({ queryKey: WORKOUT_KEYS.active });
      },
      // Refactor 2 PR 3b §4.3: a refused finish nobody predicted is reported; the screen shows it either way.
      onFinishFailed: reportRefusedFinish,
      onDiscarded: (ops) => applyDiscarded(queryClient, ops),
      // Spec 06.7 AC14: the one place a finish's landing effects run.
      onFinishSynced: createFinishLanding({ queryClient, drafts, rest: restTimers, waiting: finishWaits, tapping: isFinishTapping, landed, viewing }),
      // Spec 06.6 AC18: another tab sent it (or discarded it) and ran the reports, tracking and Hevy event; here only the
      // cache writes run, decided with this tab's own finish waits and screens.
      onRemoteOutcome: (outcome: TabOutcome) => {
        switch (outcome.type) {
          case "synced":
            if (outcome.op.kind === "create" || outcome.op.kind === "update" || outcome.op.kind === "delete") applySynced(queryClient, outbox, outcome.op, outcome.row);
            refreshFinishedElsewhere(queryClient, outcome.op.workoutId);
            return;
          case "note-synced":
            if (outcome.op.kind === "note") applyNoteSynced(queryClient, outbox, outcome.op, outcome.exercise);
            refreshFinishedElsewhere(queryClient, outcome.op.workoutId);
            return;
          case "section-synced":
            if (isSectionOp(outcome.op)) applySectionSynced(queryClient, outbox, outcome.op, outcome.section, outcome.gone);
            refreshFinishedElsewhere(queryClient, outcome.op.workoutId);
            return;
          case "failed":
            if (needsActiveReread(outcome.op, outcome.op.failure?.status)) void queryClient.invalidateQueries({ queryKey: WORKOUT_KEYS.active });
            return;
          case "discarded":
            applyDiscarded(queryClient, outcome.ops);
            return;
          case "finish-synced":
            if (outcome.op.kind === "finish") applyLandedCaches({ queryClient, drafts, rest: restTimers, waiting: finishWaits, tapping: isFinishTapping }, outcome.op, outcome.result);
            return;
          case "finish-failed":
            return;
        }
      },
      // Spec 06.6 AC21: another tab's sets show here as "Not saved yet" until they land.
      onExternalWrite: () =>
        queryClient.setQueryData<WorkoutDetail | null>(WORKOUT_KEYS.active, (d) => (d ? project(d, outbox.getState()).workout : d)),
    });
    const client = createQueuedWorkoutClient({
      rest,
      outbox,
      cached: () => queryClient.getQueryData<WorkoutDetail | null>(WORKOUT_KEYS.active),
      cachedDetail: (id) => queryClient.getQueryData<WorkoutDetail>(WORKOUT_KEYS.detail(id)),
      finishWaits,
    });
    return {
      outbox,
      client,
      editClient: rest, // Spec 18.0 D5: edit mode's plain REST client
      drafts,
      rest: restTimers,
      landed,
      channel,
    };
  }, [api, queryClient, storage, userId, tabs]);

  useEffect(() => outbox.start(), [outbox]);
  useEffect(() => watchLandedReads(queryClient, outbox), [queryClient, outbox]);
  useEffect(() => () => drafts.flushAll(), [drafts]);
  // Spec 06.6 AC20: a start, discard or structure write that lands here tells the other tabs, which re-read `/active`.
  useEffect(() => {
    if (channel === null) return;
    const unregister = registerCrossTab(queryClient, channel);
    const unwatch = queryClient.getMutationCache().subscribe((event) => {
      if (event.type !== "updated" || event.action.type !== "success") return;
      if (event.mutation.meta?.["crossTab"] === CROSS_TAB_ACTIVE.crossTab) announceActiveChanged(queryClient);
    });
    const unhear = channel.subscribe((message) => {
      if (parseTabMessage(message)?.type !== "active-changed") return;
      notifyActiveChangedElsewhere(queryClient);
      void queryClient.invalidateQueries({ queryKey: WORKOUT_KEYS.active });
    });
    return () => {
      unhear();
      unwatch();
      unregister();
    };
  }, [channel, queryClient]);
  // Spec 06.7 AC27 (minors 636, 668): the saved line goes on a route change that leaves it undrawn.
  useLandedLeave(landed);

  return (
    <OutboxContext.Provider value={outbox}>
      <DraftStoresContext.Provider value={drafts}>
        <RestStoresContext.Provider value={rest}>
          <WorkoutClientContext.Provider value={client}>
            <EditWorkoutClientContext.Provider value={editClient}>
              <LandedStoreContext.Provider value={landed}>{children}</LandedStoreContext.Provider>
            </EditWorkoutClientContext.Provider>
          </WorkoutClientContext.Provider>
        </RestStoresContext.Provider>
      </DraftStoresContext.Provider>
    </OutboxContext.Provider>
  );
}
