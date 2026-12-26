import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { onlineManager, useQueryClient } from "@tanstack/react-query";
import { planSessionChange, type SessionOp, type SessionPatch, type SessionSlot, type WorkoutDetail } from "@sin/core";

import { reportError } from "../../observability/reportError";
import { track } from "../../observability/track";
import { layoutOf, withLayout, withRegroupApplied } from "./cache";
import { WORKOUT_KEYS, useWorkoutClient } from "./queries";
import { rereadUntilLanded } from "./readGuard";
import { regroupQueueFor, type ParkedFailure, type QueueHooks } from "./regroupQueue";
import type { WorkoutClient, WorkoutExercisePatch } from "./workoutClient";
import { useMountedRef } from "../../ui/useMountedRef";
import { announceActiveChanged } from "./crossTab";

export const NO_FREE_GROUP_MESSAGE = "This workout has too many supersets";

export type RegroupOutcome =
  | { readonly status: "done" }
  | { readonly status: "refused"; readonly message: string }
  /**
   * `retry`: the change was one `{ position }` PATCH with nothing queued behind it — a plain 06.1 move, safe to re-send
   * as-is (D7); otherwise null. `plainMove`: the change was one `{ position }` PATCH of a Move, even with taps queued
   * behind it (minor 837).
   */
  | { readonly status: "failed"; readonly error: unknown; readonly retry: SessionPatch | null; readonly plainMove: boolean }
  /** Spec 10.8: queued behind a change that failed, so never sent; the failed change's outcome carries the banner. */
  | { readonly status: "dropped" }
  /** Spec 10.8 AC6: the browser reports offline, so nothing was redrawn or sent. */
  | { readonly status: "offline" };

const bodyOf = (patch: SessionPatch): WorkoutExercisePatch =>
  "position" in patch ? { position: patch.position } : { supersetGroup: patch.supersetGroup };

/**
 * Spec 10.1 AC12–AC15 as amended by Spec 10.8: plan a link / unlink / block move with `planSessionChange`, redraw the
 * cached workout from the plan at once (`withRegroupApplied`), and join the workout's `regroupQueue`, which sends the
 * PATCHes strictly one after another (online-only — never the 06.2 outbox, D6). A second tap queues behind the first.
 * `run` resolves when the whole queue has stopped and its one re-read has landed: after the last PATCH, or after the
 * first failure (later PATCHes are not sent, and changes queued behind it resolve `dropped`). `run` may be fed one
 * section's slice of the list; `positionOffset` turns the planner's local positions into absolute ones (Spec 10.3 D12).
 */
export interface Regroup {
  run: (slots: readonly SessionSlot[], op: SessionOp, options?: { positionOffset?: number }) => Promise<RegroupOutcome>;
  /** Re-send a failed plain move's own `{ position }` PATCH — absolute, so a lost response cannot move the card twice (D7, R1). */
  resend: (patch: SessionPatch, op: SessionOp) => Promise<RegroupOutcome>;
  /** True while the workout's queue is saving, whichever screen instance queued the changes (Spec 10.8 AC8, AC11). */
  saving: boolean;
  /** `saving`, read now rather than at the last render (for the structure lock). */
  isSaving: () => boolean;
  /** False between a failure and the end of its re-read: a tap then is turned away (`dropped`), so the screens disable Move and Superset. */
  accepting: boolean;
  /**
   * A change that failed after the screen that made it had gone (the lifter left mid-queue). The screen now on this
   * workout shows it: `claimOrphan` hands it over once. The list was already put back and re-read.
   */
  orphan: ParkedFailure | null;
  /** `workoutId`: the workout the screen shows; a failure parked on another one is dropped (#413). */
  claimOrphan: (workoutId: string | null) => ParkedFailure | null;
}

/**
 * The same exercises as `slots`, in the order and with the groups the cached workout has now. A tap plans from this,
 * not from the slots last drawn: the screen re-renders a task after the cache changes, so a second tap handled first
 * would plan from the list as it was before the first one. With no cached workout, or one missing an exercise, the
 * slots are used as given.
 */
export function freshSlots(detail: WorkoutDetail | null | undefined, slots: readonly SessionSlot[]): SessionSlot[] {
  if (!detail) return [...slots];
  const wanted = new Set(slots.map((s) => s.id));
  const fresh = detail.exercises
    .filter((e) => wanted.has(e.id))
    .sort((a, b) => a.position - b.position)
    .map((e): SessionSlot => ({ id: e.id, group: e.supersetGroup }));
  return fresh.length === slots.length ? fresh : [...slots];
}

/**
 * Spec 18.0 AC11: the edit screen re-reads its own detail (`refresh`), sends on the plain REST `client`, and reports
 * each saved change to `onDone` (its own telemetry and cache refresh) instead of the live `exercise_moved`. With no
 * options the behavior is the live screen's.
 */
export interface RegroupOptions {
  refresh?: readonly unknown[];
  client?: WorkoutClient;
  onDone?: (op: SessionOp) => void;
}

export function useRegroup({ refresh = WORKOUT_KEYS.active, client, onDone }: RegroupOptions = {}): Regroup {
  const queryClient = useQueryClient();
  const live = useWorkoutClient();
  const sender = client ?? live;
  // Callers build the key array on every render; the queue is per key, so find it by the key's text.
  const keyText = JSON.stringify(refresh);
  const queue = useMemo(() => regroupQueueFor(queryClient, JSON.parse(keyText) as readonly unknown[]), [queryClient, keyText]);
  const saving = useSyncExternalStore(queue.subscribe, queue.isSaving);
  const accepting = useSyncExternalStore(queue.subscribe, queue.accepts);
  const orphan = useSyncExternalStore(queue.subscribe, queue.parked);
  // Whether this screen is still there when a change it queued settles.
  const alive = useMountedRef();
  // The latest options, read when the queue sends or stops (which may be after this screen has gone, AC11).
  const options = useRef({ refresh, onDone, sender });
  useEffect(() => {
    options.current = { refresh, onDone, sender };
  });

  const hooks = useMemo<QueueHooks>(
    () => ({
      send: (patch, signal) => options.current.sender.updateWorkoutExercise(patch.id, bodyOf(patch), { signal }),
      onStop: async ({ saved, failedChange }) => {
        // AC4: take the failed change (and the ones dropped behind it) off the screen now. The re-read below then
        // brings the server's state; with the network down it can't, and this is what stays.
        const before = failedChange?.before;
        if (before) queryClient.setQueryData<WorkoutDetail | null>(options.current.refresh, (d) => (d ? withLayout(d, before) : d));
        // Minor 539: a set write's guard can cancel one re-read; a timed join or couple reads the cache next.
        await rereadUntilLanded(queryClient, options.current.refresh);
        // Spec 06.6 AC20: the other tabs re-read the live workout once the whole queue has stopped.
        if (saved.length > 0) announceActiveChanged(queryClient);
        const done = options.current.onDone;
        for (const op of saved) {
          // #448: one step that throws is reported, and the later saved changes still get theirs.
          try {
            if (done) done(op);
            else if (op.type === "move") track("exercise_moved", { direction: op.direction });
          } catch (error) {
            reportError(error, { source: "workouts", op: "regroup" });
          }
        }
      },
    }),
    [queryClient],
  );

  /** Everything before the first `await` is synchronous: an `await` before the redraw would let a second tap plan from the old cache. */
  const enqueue = useCallback(
    async (patches: readonly SessionPatch[], op: SessionOp): Promise<RegroupOutcome> => {
      // Minor 837: one `{ position }` PATCH of a Move — the move copy, even when taps queued behind it rule out Try again.
      const plainMove = op.type === "move" && patches.length === 1 && "position" in patches[0]!;
      // Read once before the redraw: a write inside the updater is invisible to TypeScript's narrowing (minor 1061).
      // Both calls are synchronous, so it is the same data.
      const cached = queryClient.getQueryData<WorkoutDetail | null>(options.current.refresh);
      const workoutId = cached ? cached.id : null;
      const before = cached ? layoutOf(cached) : undefined;
      queryClient.setQueryData<WorkoutDetail | null>(options.current.refresh, (d) => (d ? withRegroupApplied(d, patches) : d));
      const result = await queue.enqueue({ patches, op, ...(before ? { before } : {}) }, hooks);
      if (result.status === "failed" && !alive.current) {
        // AC11: nobody here to raise the banner. The screen that joined the queue claims it.
        queue.park({ error: result.error, retry: result.retry, plainMove, op, workoutId });
        return { status: "dropped" };
      }
      if (result.status === "failed") return { ...result, plainMove };
      return result.status === "saved" ? { status: "done" } : result;
    },
    [alive, hooks, queryClient, queue],
  );

  /** Why a tap can't start now, if it can't. After a failure the cache is not the server's state until the re-read lands. */
  const turnedAway = useCallback((): RegroupOutcome | null => {
    if (!onlineManager.isOnline()) return { status: "offline" };
    return queue.accepts() ? null : { status: "dropped" };
  }, [queue]);

  const run = useCallback(
    async (slots: readonly SessionSlot[], op: SessionOp, options: { positionOffset?: number } = {}): Promise<RegroupOutcome> => {
      const away = turnedAway();
      if (away) return away;
      const plan = planSessionChange(slots, op);
      if (!plan.ok) return { status: "refused", message: plan.reason === "cap" ? plan.message : NO_FREE_GROUP_MESSAGE };
      if (plan.patches.length === 0) return { status: "done" };
      // Spec 10.3 P1: `slots` may be one section's slice of the workout; its positions start at `positionOffset`.
      const offset = options.positionOffset ?? 0;
      const patches = offset === 0 ? plan.patches : plan.patches.map((p) => ("position" in p ? { ...p, position: p.position + offset } : p));
      return enqueue(patches, op);
    },
    [enqueue, turnedAway],
  );

  const resend = useCallback(async (patch: SessionPatch, op: SessionOp): Promise<RegroupOutcome> => turnedAway() ?? enqueue([patch], op), [enqueue, turnedAway]);

  return { run, resend, saving, isSaving: queue.isSaving, accepting, orphan, claimOrphan: queue.claim };
}
