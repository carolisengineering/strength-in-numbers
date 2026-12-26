import { z } from "zod";
import { RoutineItemInputSchema } from "@sin/core";

import { reportError } from "../../observability/reportError";
import type { StorageOp } from "../../observability/reportSources";
import { watchExternalWrites, type StorageAdapter } from "../../storage/storage";
import { clearIfWorkout, StoredFile } from "../../storage/storedFile";
import { remainingSeconds, type RestTimer } from "./restTimer";
import { once } from "./once";

/** Under the existing `sin:workout:` prefix, so logout and its write block already cover it (Spec 17.1 AC47, AC51). */
export const REST_KEY = "sin:workout:rest";
/** A stored start further ahead than this means the device clock was moved back (AC46). */
export const FUTURE_TOLERANCE_MS = 5000;

// The 900 s bound is the routine schema's, never a literal here (§8).
const restBound = RoutineItemInputSchema.shape.restSeconds;
const RestFileSchema = z.object({
  v: z.literal(1),
  userId: z.string(),
  workoutId: z.string(),
  startedAt: z.number(),
  durationS: z.number().int().min(1).refine((d) => restBound.safeParse(d).success),
});
type RestFile = z.infer<typeof RestFileSchema>;
const parseRestFile = (json: unknown): RestFile | null => {
  const parsed = RestFileSchema.safeParse(json);
  return parsed.success ? parsed.data : null;
};

export interface RestStore {
  get(): RestTimer | null;
  subscribe(listener: () => void): () => void;
  start(durationS: number): void;
  clear(): void;
  readonly now: () => number;
}

export interface RestStoreDeps {
  storage: StorageAdapter;
  userId: string;
  workoutId: string;
  now?: () => number;
  report?: (error: unknown, op: StorageOp) => void;
  /** Spec 06.6 AC23: another tab's write to the rest key. Defaults to the `storage` event (`watchExternalWrites`). */
  externalWrites?: (key: string, onWrite: () => void) => () => void;
}

/**
 * The rest timer for one (user, workout) pair (Spec 17.1 §6.10, AC46). React-free; an external store read with
 * `useSyncExternalStore`, so only the readout and the line re-render. Writes are immediate (one tiny write per log).
 * The only thing ever reported is the storage error, tagged with a static source; never a time, a length or a name.
 */
export function createRestStore(deps: RestStoreDeps): RestStore {
  const { storage, userId, workoutId } = deps;
  const now = deps.now ?? Date.now;
  const report = deps.report ?? ((error: unknown, op: StorageOp) => reportError(error, { source: "workout-rest", op }));
  const reportOnce = once(report);
  const listeners = new Set<() => void>();
  const file = new StoredFile(storage, REST_KEY, parseRestFile);

  function dropStored(): void {
    const removed = file.write(null);
    if (!removed.ok) reportOnce(removed.error, "remove");
  }

  /** `quiet`: another tab's write is read with the same checks, but a value this store would drop is left alone (AC23). */
  function load(quiet = false): RestTimer | null {
    const drop = quiet ? () => undefined : dropStored;
    const read = file.read();
    if (read.kind === "blocked") {
      reportOnce(read.error, "read");
      return null;
    }
    // Stale or tampered values are the normal case, so dropped silently: unreadable (the read tried to remove it), another
    // user, another workout, a moved clock, an expired rest. Only a remove that fails is reported, once (minor 1288).
    if (read.kind === "unreadable") {
      if (!read.removed) reportOnce(read.removeError, "remove");
      return null;
    }
    if (read.kind === "absent") return null;
    const data = read.value;
    if (data.userId !== userId || data.workoutId !== workoutId || data.startedAt > now() + FUTURE_TOLERANCE_MS) {
      drop();
      return null;
    }
    const restored = { startedAt: data.startedAt, durationS: data.durationS };
    if (remainingSeconds(restored, now()) === 0) {
      drop(); // an expired rest restores as no timer, not "Ready"
      return null;
    }
    return restored;
  }

  let timer = load();

  // AC23: one rest timer for the workout, whichever tab started it.
  (deps.externalWrites ?? watchExternalWrites)(REST_KEY, () => {
    const next = load(true);
    if (next?.startedAt === timer?.startedAt && next?.durationS === timer?.durationS) return;
    timer = next;
    emit();
  });

  function persist(): void {
    const written = file.write(timer === null ? null : { v: 1, userId, workoutId, startedAt: timer.startedAt, durationS: timer.durationS });
    if (!written.ok) reportOnce(written.error, "write");
  }

  function emit(): void {
    for (const listener of listeners) listener();
  }

  return {
    get: () => timer,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    start: (durationS) => {
      timer = { startedAt: now(), durationS };
      persist();
      emit();
    },
    clear: () => {
      if (timer === null) return;
      timer = null;
      persist();
      emit();
    },
    now,
  };
}

/** Remove the stored value when it belongs to `workoutId`, without building a store. */
export function clearWorkoutRest(storage: StorageAdapter, workoutId: string): void {
  clearIfWorkout(storage, REST_KEY, workoutId); // unreadable: the next store built drops it
}

export interface RestStores {
  forWorkout(workoutId: string): RestStore;
  /** Finish / discard / gone: works whether or not that workout's store is cached. */
  clearWorkout(workoutId: string): void;
}

/** One cached store for the active workout; it outlives the session screen, so leaving and returning keeps the rest (AC50). */
export function createRestStores(
  storage: StorageAdapter,
  userId: string,
  now?: () => number,
  externalWrites?: RestStoreDeps["externalWrites"],
): RestStores {
  let current: { workoutId: string; store: RestStore } | null = null;
  return {
    forWorkout: (workoutId) => {
      if (current?.workoutId === workoutId) return current.store;
      const store = createRestStore({ storage, userId, workoutId, ...(now ? { now } : {}), ...(externalWrites ? { externalWrites } : {}) });
      current = { workoutId, store };
      return store;
    },
    clearWorkout: (workoutId) => {
      if (current?.workoutId === workoutId) current.store.clear();
      // Always also the stored value: `clear()` is a no-op when the memory timer is already null.
      clearWorkoutRest(storage, workoutId);
    },
  };
}
