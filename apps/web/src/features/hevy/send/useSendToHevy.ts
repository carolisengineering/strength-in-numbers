import { isCancelledError, useIsMutating, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useCallback, useSyncExternalStore } from "react";
import type { HevyLinkState, HevyMapping } from "@sin/core";

import type { ApiClient } from "../../../api/client";
import { useApi } from "../../../auth/useApi";
import { useCatalogStore } from "../../catalog/CatalogProvider";
import type { CatalogStore } from "../../catalog/catalogStore";
import { useWorkoutClient } from "../../workouts/queries";
import type { WorkoutClient } from "../../workouts/workoutClient";
import type { HevyClient } from "../client/hevyClient";
import { reportHevyError } from "../client/hevyErrors";
import { HEVY_KEYS, HEVY_SEND_KEYS } from "../keys";
import { hevyMappingQuery } from "../mapping/useHevyMapping";
import { sleep } from "../sharedClient";
import { useHevyClient } from "../useHevyClient";
import { rootOfRows } from "./rootOf";
import { runSend, type SendIntent, type SendOutcome } from "./runSend";
import { sendRegistryFor, type Landed } from "./sendRegistry";
import { workoutDetailOnce } from "./workoutDetailOnce";

export type { Landed } from "./sendRegistry";

/**
 * Spec 20.2 AC5: the one send per workout — a TanStack mutation keyed `["hevy","send",id]` plus the query client's
 * `SendRegistry` (refactor PR 14c), so a double tap, a second mounted section (or Phase B's auto-push) attaches to the
 * run already going instead of starting another. The run lives here, not in a component: leaving the screen mid-send
 * still reaches `complete`, and `onSettled` (a mutation option, so it runs after an unmount) refreshes the link.
 */

/**
 * Minor 263: the mapping a caller has just read fresh, for this run only (auto-push's check). Never the workout: the run
 * reads it right before its begin, so an edit made just after the finish is in the copy Hevy gets (AC4).
 */
export interface SendReads {
  mapping: HevyMapping;
}

export interface SendVariables {
  intent: SendIntent;
  leaveOut?: ReadonlySet<string>;
  /** D6 / owner answer Q5: never update an existing copy (Phase B's auto-push). */
  createOnly?: boolean;
  reads?: SendReads;
}

export interface SendContext {
  api: ApiClient;
  hevy: HevyClient | null;
  workouts: WorkoutClient;
  catalog: CatalogStore;
}

/** Test-only: complete's retry waits (1 s, 2 s, 4 s in the app). */
let sendSleep: (ms: number) => Promise<void> = (ms) => sleep(ms);
export function setSendSleepForTests(fn: (ms: number) => Promise<void>): void {
  sendSleep = fn;
}

/** The mutation's options, shared with Phase B's runner: the deps, the run, and the refresh when it settles. */
export function sendMutationOptions(queryClient: QueryClient, ctx: SendContext, workoutId: string) {
  return {
    mutationKey: HEVY_SEND_KEYS.send(workoutId),
    networkMode: "always" as const,
    retry: false,
    mutationFn: async ({ intent, leaveOut, createOnly, reads }: SendVariables): Promise<SendOutcome> => {
      // AC3 guard: the section never offers a button without a key.
      if (ctx.hevy === null) return { kind: "failed", reason: "bad_key" };
      // The rows as they are at the tap (not a subscription).
      const rootOf = rootOfRows(ctx.catalog.getState().rows);
      return runSend(intent, {
        workoutId,
        // AC16: both reads fail at once offline (`networkMode: "always"`), never paused and sent later.
        getDetail: () => queryClient.fetchQuery(workoutDetailOnce(queryClient, ctx.workouts, workoutId)),
        getMapping: () => (reads ? Promise.resolve(reads.mapping) : queryClient.fetchQuery({ ...hevyMappingQuery(ctx.api), networkMode: "always" })),
        rootOf,
        hevy: ctx.hevy,
        api: ctx.api,
        sleep: (ms) => sendSleep(ms),
        // Through reportHevyError, which marks the failure: a mapping or link read watching the same key then does not
        // report it again (refactor 2 PR 3b-1 final review).
        report: (op, error) => reportHevyError(error, { source: "hevy-send", op }),
        ...(leaveOut ? { leaveOut } : {}),
        ...(createOnly ? { createOnly } : {}),
      });
    },
    onSettled: async (outcome: SendOutcome | undefined, _error: unknown, variables: SendVariables) => {
      // Minor 1014 (#454): a refresh that rejects must not lose the run; `settle` then reads the cached link. Both refreshes
      // are waited for, so one that rejects early can't let `settle` read the link before its own refresh lands. A
      // rejection is reported, a cancel is not (minor 1152).
      const refreshed = await Promise.allSettled([
        queryClient.invalidateQueries({ queryKey: HEVY_SEND_KEYS.link(workoutId) }),
        // The status carries `linkCount`.
        queryClient.invalidateQueries({ queryKey: HEVY_KEYS.statusAll }),
      ]);
      for (const result of refreshed) {
        if (result.status === "rejected" && !isCancelledError(result.reason)) reportHevyError(result.reason, { source: "hevy-send", op: "send-refresh" });
      }
      const base = queryClient.getQueryData<HevyLinkState>(HEVY_SEND_KEYS.link(workoutId))?.state;
      sendRegistryFor(queryClient).settle(
        workoutId,
        outcome === undefined || base === undefined ? undefined : { outcome, base, ...(variables.leaveOut ? { leaveOut: variables.leaveOut } : {}) },
      );
    },
  };
}

export type SendRunOptions = { leaveOut?: ReadonlySet<string>; createOnly?: boolean; reads?: SendReads };

/**
 * Spec 20.2 Phase B: the send for any workout, made per call — the same options, deps, key and `onSettled` as the
 * button's mutation, so a run started here (auto-push) and one started by the section join one in-flight entry.
 */
export function useSendRunner(): (workoutId: string, intent: SendIntent, opts?: SendRunOptions) => Promise<SendOutcome> {
  const queryClient = useQueryClient();
  const api = useApi();
  const hevy = useHevyClient();
  const workouts = useWorkoutClient();
  const catalog = useCatalogStore();
  return useCallback(
    (workoutId: string, intent: SendIntent, opts: SendRunOptions = {}) =>
      sendRegistryFor(queryClient).join(workoutId, () =>
        queryClient
          .getMutationCache()
          .build(queryClient, sendMutationOptions(queryClient, { api, hevy, workouts, catalog }, workoutId))
          .execute({ intent, ...opts }),
      ),
    [queryClient, api, hevy, workouts, catalog],
  );
}

export function useSendToHevy(workoutId: string): {
  run(intent: SendIntent, opts?: SendRunOptions): Promise<SendOutcome>;
  pending: boolean;
  /** Whether a run is going for this workout right now, read at the call (not the last render's `pending`). */
  isRunning(): boolean;
  landed: Landed | null;
} {
  const queryClient = useQueryClient();
  const registry = sendRegistryFor(queryClient);
  const runner = useSendRunner();
  // `onSettled` records the outcome before the mutation stops counting as pending, and before the registry drops the
  // run, so this re-render reads it. The registry covers the moment before the mutation counts: TanStack tells
  // `useIsMutating` only after its notify batch, and a tap in that gap would join auto-push's create-only run (#451).
  const subscribe = useCallback((listener: () => void) => registry.subscribe(listener), [registry]);
  const running = useSyncExternalStore(subscribe, () => registry.running(workoutId));
  const pending = useIsMutating({ mutationKey: HEVY_SEND_KEYS.send(workoutId) }) > 0 || running;
  const run = useCallback((intent: SendIntent, opts: SendRunOptions = {}) => runner(workoutId, intent, opts), [workoutId, runner]);
  const isRunning = useCallback(() => registry.running(workoutId), [registry, workoutId]);
  return { run, pending, isRunning, landed: registry.landed(workoutId) };
}
