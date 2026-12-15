import { z } from "zod";
import { DISTANCE_UNIT_VALUES, SET_TYPE_VALUES, WEIGHT_UNIT_VALUES } from "@sin/core";
import { reportError } from "../../../observability/reportError";
import type { StorageOp } from "../../../observability/reportSources";
import type { StorageAdapter } from "../../../storage/storage";
import { clearIfWorkout, StoredFile, type UnreadableReason } from "../../../storage/storedFile";

/** Under the existing `sin:workout:` prefix, so logout and a lost session already clear it (Spec 06.5 §4). */
export const DRAFTS_KEY = "sin:workout:drafts";
export const DRAFT_DEBOUNCE_MS = 300;

const DraftFieldsSchema = z.object({
  weight: z.string(),
  reps: z.string(),
  distance: z.string(),
  minutes: z.string(),
  seconds: z.string(),
  rpe: z.string(),
  // Spec 18.1 AC14: a file written by the previous bundle has no calories; it still loads.
  calories: z.string().default(""),
  weightUnit: z.enum(WEIGHT_UNIT_VALUES),
  distanceUnit: z.enum(DISTANCE_UNIT_VALUES),
  setType: z.enum(SET_TYPE_VALUES),
});
/** The ten entry-row fields. `attemptKey` is deliberately absent: it is re-minted on restore (§4). */
export type DraftFields = z.infer<typeof DraftFieldsSchema>;

const DraftFileSchema = z.object({
  v: z.literal(1),
  userId: z.string(),
  workoutId: z.string(),
  byExercise: z.record(z.string(), DraftFieldsSchema),
});
type DraftFile = z.infer<typeof DraftFileSchema>;
const parseDraftFile = (json: unknown): DraftFile | null => {
  const parsed = DraftFileSchema.safeParse(json);
  return parsed.success ? parsed.data : null;
};

export interface DraftStore {
  get(workoutExerciseId: string): DraftFields | undefined;
  set(workoutExerciseId: string, fields: DraftFields): void;
  /** Immediate, not debounced: a stale draft restoring after a log would be a visible bug. */
  clearExercise(workoutExerciseId: string): void;
  clearWorkout(workoutId: string): void;
  /** Drop entries for exercises no longer in the workout (AC10). */
  retainOnly(ids: ReadonlySet<string>): void;
  flush(): void;
  dispose(): void;
}

export interface DraftStoreDeps {
  storage: StorageAdapter;
  userId: string;
  workoutId: string;
  /** `reason` only for an unreadable file (refactor 2 PR 3b §4.4: StoredFile's `json` or `refused`). */
  report?: (error: unknown, op: StorageOp, reason?: UnreadableReason) => void;
}

/**
 * The persisted entry-row drafts for one (user, workout) pair (Spec 06.5 §6.1). React-free: tests
 * drive it with `memoryStorageAdapter()` and fake timers. Values are measures only; the only thing
 * ever reported is the error, tagged with a static source.
 */
export function createDraftStore(deps: DraftStoreDeps): DraftStore {
  const { storage, userId, workoutId } = deps;
  const report =
    deps.report ??
    ((error: unknown, op: StorageOp, reason?: UnreadableReason) => {
      if (reason === undefined) reportError(error, { source: "workout-drafts", op });
      else reportError(error, { source: "workout-drafts", op, reason });
    });
  let reported = false;
  const reportOnce = (error: unknown, op: StorageOp, reason?: UnreadableReason) => {
    if (reported) return;
    reported = true;
    report(error, op, reason);
  };

  // A Map, not a plain object: a stored key such as "__proto__" is then just a key.
  const byExercise = new Map<string, DraftFields>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;
  const file = new StoredFile(storage, DRAFTS_KEY, parseDraftFile);

  function dropStored(): void {
    file.write(null); // a failed remove is ignored either way: the value is not read again
  }

  function load(): void {
    const read = file.read();
    if (read.kind === "blocked") {
      reportOnce(read.error, "read");
      return;
    }
    if (read.kind === "absent") return;
    if (read.kind === "unreadable") {
      // The read tried to remove it; a remove that threw is not reported: the value is not read again.
      reportOnce(new Error("unreadable drafts"), "read", read.reason);
      return;
    }
    // The normal stale case, so silent: another user, or a workout that is no longer this one.
    if (read.value.userId !== userId || read.value.workoutId !== workoutId) {
      dropStored();
      return;
    }
    for (const [id, fields] of Object.entries(read.value.byExercise)) byExercise.set(id, fields);
  }
  load();

  function clearTimer(): void {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  }

  function write(): void {
    clearTimer();
    const written = file.write(byExercise.size === 0 ? null : { v: 1, userId, workoutId, byExercise: Object.fromEntries(byExercise) });
    if (!written.ok) reportOnce(written.error, "write");
  }

  function schedule(): void {
    clearTimer();
    timer = setTimeout(write, DRAFT_DEBOUNCE_MS);
  }

  return {
    get: (id) => byExercise.get(id),
    set: (id, fields) => {
      if (disposed) return;
      // Copy the ten fields by name: a caller passing a wider object must not leak `attemptKey` to disk.
      byExercise.set(id, {
        weight: fields.weight,
        reps: fields.reps,
        distance: fields.distance,
        minutes: fields.minutes,
        seconds: fields.seconds,
        rpe: fields.rpe,
        calories: fields.calories,
        weightUnit: fields.weightUnit,
        distanceUnit: fields.distanceUnit,
        setType: fields.setType,
      });
      schedule();
    },
    clearExercise: (id) => {
      if (!byExercise.delete(id)) return;
      write();
    },
    clearWorkout: (id) => {
      if (id !== workoutId) return;
      byExercise.clear();
      write();
    },
    retainOnly: (ids) => {
      let changed = false;
      for (const id of [...byExercise.keys()]) {
        if (!ids.has(id)) {
          byExercise.delete(id);
          changed = true;
        }
      }
      if (changed) schedule();
    },
    flush: () => {
      if (timer !== null) write();
    },
    dispose: () => {
      if (timer !== null) write();
      disposed = true;
    },
  };
}

/** Remove the stored value when it belongs to `workoutId`, without building a store (which would drop another workout's value). */
export function clearWorkoutDrafts(storage: StorageAdapter, workoutId: string): void {
  clearIfWorkout(storage, DRAFTS_KEY, workoutId); // unreadable: the next store built for a workout drops it and reports
}

export interface DraftStores {
  forWorkout(workoutId: string): DraftStore;
  /** Finish / discard / gone: works whether or not that workout's store is cached. */
  clearWorkout(workoutId: string): void;
  flushAll(): void;
}

/** One cached store for the active workout; asking for another workout disposes (flushes) the old one. */
export function createDraftStores(storage: StorageAdapter, userId: string): DraftStores {
  let current: { workoutId: string; store: DraftStore } | null = null;
  return {
    forWorkout: (workoutId) => {
      if (current?.workoutId === workoutId) return current.store;
      current?.store.dispose();
      const store = createDraftStore({ storage, userId, workoutId });
      current = { workoutId, store };
      return store;
    },
    clearWorkout: (workoutId) => {
      if (current?.workoutId === workoutId) current.store.clearWorkout(workoutId);
      else clearWorkoutDrafts(storage, workoutId);
    },
    flushAll: () => current?.store.flush(),
  };
}
