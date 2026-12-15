import { onlineManager, type QueryClient, type QueryKey } from "@tanstack/react-query";
import type { SessionOp, SessionPatch } from "@sin/core";

import { ApiError } from "../../api";
import { reportError } from "../../observability/reportError";
import type { LayoutRow } from "./cache";

/** Minor 1122: nobody awaits the stop step, so a throw from it is reported here. */
const reportStop = (error: unknown): void => {
  reportError(error, { source: "workouts", op: "regroup-stop" });
};

/**
 * Spec 10.8: the queue of regroup changes (moves, superset links) for one cached workout. A tap redraws the cache at
 * once and joins this queue; the queue sends each change's PATCHes strictly in order, one at a time (Spec 10.1 §9(b)).
 * On the first failure it drops everything still queued. When it stops (drained or failed) it runs the caller's stop
 * step once (the re-read and the success steps) and only then settles every waiting change.
 *
 * It lives outside React, one per query client and workout query key, so a screen that unmounts and comes back
 * mid-queue (History and back) joins the queue that is still running: the lock holds, and no read can land a
 * half-saved order (AC11). Nothing here is stored; a reload reads the server's state.
 *
 * #399: each PATCH has `REGROUP_SAVE_LIMIT_MS`. One that hasn't answered by then is aborted and fails as `ApiError.timedOut`
 * (or, offline at that moment, as a plain network error: minor 1072), so a hung request (or a hung token step before
 * it) can't hold the lock until a reload. The stop step (its re-read)
 * has the same limit: past it the lock is let go and the changes settle, while the step may still finish later.
 */
export const REGROUP_SAVE_LIMIT_MS = 20_000;

export interface QueuedChange {
  readonly patches: readonly SessionPatch[];
  readonly op: SessionOp;
  /** The list's order and groups before this change was redrawn, for the stop step to put back if it fails. */
  readonly before?: readonly LayoutRow[];
}

export type ChangeResult =
  | { readonly status: "saved" }
  /** `retry`: the change was one `{ position }` patch with nothing queued behind it (Spec 10.1 R1); otherwise null. */
  | { readonly status: "failed"; readonly error: unknown; readonly retry: SessionPatch | null }
  /** Queued behind a change that failed: never sent. */
  | { readonly status: "dropped" };

/** A failure whose screen had gone by the time it was known, kept for the next screen on this workout (AC11). */
export interface ParkedFailure {
  readonly error: unknown;
  readonly retry: SessionPatch | null;
  /** The change was one `{ position }` PATCH of a Move, even with taps queued behind it (minor 837). */
  readonly plainMove: boolean;
  readonly op: SessionOp;
  /** #413: the cached workout the change was made on (null when nothing was cached at the tap). */
  readonly workoutId: string | null;
}

export interface QueueHooks {
  /** `signal` aborts when the PATCH runs past `REGROUP_SAVE_LIMIT_MS`; its late answer is ignored. */
  send(patch: SessionPatch, signal: AbortSignal): Promise<unknown>;
  /** Runs once each time the queue stops sending, before any waiting change settles. `saved` is in sending order. */
  onStop(stop: { readonly saved: readonly SessionOp[]; readonly failed: boolean; readonly failedChange: QueuedChange | null }): Promise<void>;
}

export interface RegroupQueue {
  /** The latest call's hooks are the ones used from then on. */
  enqueue(change: QueuedChange, hooks: QueueHooks): Promise<ChangeResult>;
  /** True from the first change until its stop step has answered (the screens' lock). */
  isSaving(): boolean;
  /** False between a failure and the end of its stop step: the cache is not the server's state yet, so no plan may start from it. */
  accepts(): boolean;
  subscribe(listener: () => void): () => void;
  /** Resolves once no PATCH is unsent or in flight (at once when none is). The stop step may still be running. */
  idle(): Promise<void>;
  /** True while a PATCH is unsent or in flight. */
  sending(): boolean;
  /** Keep a failure nobody was there to show. A newer one replaces it. */
  park(failure: ParkedFailure): void;
  /** The parked failure, if any (the same object until it is claimed or replaced). */
  parked(): ParkedFailure | null;
  /**
   * Take the parked failure: the caller shows it, once. #413: the live key is shared by every workout, so a failure
   * parked on another workout (ended elsewhere) is dropped here and not returned. When either workout id is unknown
   * (null) it is returned, as before.
   */
  claim(workoutId: string | null): ParkedFailure | null;
  /** Changes each time sending starts: a read compares it to know a change was sent while it was in flight. */
  epoch(): number;
}

interface Entry {
  readonly change: QueuedChange;
  readonly resolve: (result: ChangeResult) => void;
}

/** #399, final review: resolves when `work` does, or after `REGROUP_SAVE_LIMIT_MS`, whichever is first. */
async function upToLimit(work: Promise<void>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, REGROUP_SAVE_LIMIT_MS);
  });
  try {
    await Promise.race([work, limit]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * #399: the PATCH, or a failure once it has run `REGROUP_SAVE_LIMIT_MS` (its request aborted): `ApiError.timedOut` while
 * the phone is online, else `ApiError.network` (both with no request id; 1059). Minor 1072: the phone's state at the
 * limit is what the lifter lived through, so a banner shown late (the stop step can take up to the limit again, or a
 * parked failure is claimed later) still tells it.
 */
async function sendWithLimit(hooks: QueueHooks, patch: SessionPatch): Promise<unknown> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      const cause = new Error("regroup save timed out");
      reject(onlineManager.isOnline() ? ApiError.timedOut(cause) : ApiError.network("", cause));
    }, REGROUP_SAVE_LIMIT_MS);
  });
  try {
    return await Promise.race([hooks.send(patch, controller.signal), limit]);
  } finally {
    clearTimeout(timer);
  }
}

function createQueue(): RegroupQueue {
  const pending: Entry[] = [];
  const listeners = new Set<() => void>();
  let idleWaiters: (() => void)[] = [];
  let hooks: QueueHooks | null = null;
  let sending = false;
  let stopping = 0;
  let refusing = 0;
  let epoch = 0;
  let lastState = "false:true";
  let stopChain: Promise<void> = Promise.resolve();
  let parked: ParkedFailure | null = null;
  const tell = (): void => {
    for (const listener of [...listeners]) listener();
  };

  const isSaving = (): boolean => sending || stopping > 0;
  const announce = (): void => {
    const state = `${isSaving()}:${refusing === 0}`;
    if (state === lastState) return;
    lastState = state;
    tell();
  };

  async function send(): Promise<void> {
    sending = true;
    epoch += 1;
    announce();
    const settled: [Entry, ChangeResult][] = [];
    const saved: SessionOp[] = [];
    let failedChange: QueuedChange | null = null;
    while (pending.length > 0) {
      const entry = pending[0]!;
      try {
        for (const patch of entry.change.patches) await sendWithLimit(hooks!, patch);
      } catch (error) {
        pending.shift();
        const behind = pending.splice(0);
        const only = entry.change.patches.length === 1 ? entry.change.patches[0]! : null;
        settled.push([entry, { status: "failed", error, retry: only !== null && "position" in only && behind.length === 0 ? only : null }]);
        for (const dropped of behind) settled.push([dropped, { status: "dropped" }]);
        failedChange = entry.change;
        break;
      }
      pending.shift();
      saved.push(entry.change.op);
      settled.push([entry, { status: "saved" }]);
    }
    const failed = failedChange !== null;
    // Release the reads before the stop step: its own re-read is one of them.
    sending = false;
    stopping += 1;
    if (failed) refusing += 1;
    const waiters = idleWaiters;
    idleWaiters = [];
    for (const release of waiters) release();
    announce();
    stopChain = stopChain
      // A hung re-read must not hold the lock either (#399, final review): past the limit the changes settle.
      // A rejected stop step: reported (minor 1122), and the changes still settle.
      .then(() => upToLimit(hooks!.onStop({ saved, failed, failedChange }).catch(reportStop)))
      .catch(reportStop) // a stop step that throws must not leave the screen locked; reported (minor 1122)
      .then(() => {
        stopping -= 1;
        if (failed) refusing -= 1;
        for (const [entry, result] of settled) entry.resolve(result);
        announce();
      });
  }

  return {
    enqueue(change, latest) {
      hooks = latest;
      return new Promise<ChangeResult>((resolve) => {
        pending.push({ change, resolve });
        if (!sending) void send();
      });
    },
    isSaving,
    accepts: () => refusing === 0,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    idle: () => (sending ? new Promise<void>((resolve) => idleWaiters.push(resolve)) : Promise.resolve()),
    sending: () => sending,
    park(failure) {
      parked = failure;
      tell();
    },
    parked: () => parked,
    claim(workoutId) {
      const failure = parked;
      parked = null;
      if (failure) tell();
      // Either side unknown (nothing cached at the tap, or at the claim) shows it, as before #413 (code review).
      const mine = failure !== null && (failure.workoutId === null || workoutId === null || failure.workoutId === workoutId);
      return mine ? failure : null;
    },
    epoch: () => epoch,
  };
}

const queues = new WeakMap<QueryClient, Map<string, RegroupQueue>>();

const existing = (queryClient: QueryClient, key: QueryKey): RegroupQueue | undefined => queues.get(queryClient)?.get(JSON.stringify(key));

export function regroupQueueFor(queryClient: QueryClient, key: QueryKey): RegroupQueue {
  let byKey = queues.get(queryClient);
  if (!byKey) {
    byKey = new Map();
    queues.set(queryClient, byKey);
  }
  const name = JSON.stringify(key);
  let queue = byKey.get(name);
  if (!queue) {
    queue = createQueue();
    byKey.set(name, queue);
  }
  return queue;
}

/** Whether anything has regrouped this workout on this client (a read alone never makes a queue). */
export function hasRegroupQueue(queryClient: QueryClient, key: QueryKey): boolean {
  return existing(queryClient, key) !== undefined;
}

/** Resolves once the workout's queue has no PATCH unsent or in flight; at once when there is no queue. */
export function awaitRegroupIdle(queryClient: QueryClient, key: QueryKey): Promise<void> {
  return existing(queryClient, key)?.idle() ?? Promise.resolve();
}

/**
 * Spec 10.8 AC7: how every `queryFn` for a workout key reads. The read waits until nothing is being sent, and an
 * answer that was in flight while a change was sent is thrown away and asked for again, so no read can put an
 * older or half-saved order over the redrawn list. While nothing is being sent the client is called in the same tick.
 *
 * Minor 832: a read canceled while it waits (its screen gone, or `cancelQueries`) sends nothing. The query's signal is
 * read only before a wait, and before a repeat read, the same trade-off (minor 1133), because reading it makes TanStack
 * cancel and revert the read when its last observer leaves, where a read that doesn't wait finishes and fills the
 * cache, as before.
 */
export async function readWhenRegroupIdle<T>(
  queryClient: QueryClient,
  key: QueryKey,
  read: () => Promise<T>,
  context?: { readonly signal: AbortSignal },
): Promise<T> {
  // Looked up each time, never made here: a workout that is only read gets no queue, and one made while the read
  // was in flight starts at a later epoch than "none" (0).
  const epoch = (): number => existing(queryClient, key)?.epoch() ?? 0;
  for (;;) {
    const queue = existing(queryClient, key);
    while (queue?.sending()) {
      const signal = context?.signal;
      await queue.idle();
      signal?.throwIfAborted();
    }
    const before = epoch();
    const answer = await read();
    if (epoch() === before) return answer;
    context?.signal.throwIfAborted(); // minor 1133: canceled while its thrown-away read was out
  }
}
