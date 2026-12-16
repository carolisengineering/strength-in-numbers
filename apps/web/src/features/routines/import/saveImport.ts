import type { CreateExercise, Exercise } from "@sin/core";

import { ApiError } from "../../../api";
import { reportError } from "../../../observability/reportError";
import type { CreatedExerciseLedger } from "../../catalog/createdExerciseLedger";
import { EXERCISE_LIMIT_MESSAGE } from "../../catalog/fieldErrors";
import { catalogNameIndex } from "../../catalog/nameIndex";
import { CatalogRefreshError } from "../../catalog/refreshCatalogOrThrow";
import { classifyExerciseError } from "../../exercises/exerciseErrors";
import { LIMIT_MESSAGE, OFFLINE_SAVE, RATE_LIMITED, SAVE_FAILED } from "../messages";
import type { PreparedBody } from "../RoutineEditor";
import type { Draft } from "../routineDraft";
import type { RoutineWriteInput } from "../validateDraft";
import type { PendingExercise } from "./handoff";
import { createFailed } from "./messages";

export interface SaveImportDeps {
  readonly createCustom: (input: CreateExercise) => Promise<Exercise>;
  /** Rejects when the list couldn't be refreshed (minor 821). */
  readonly refresh: (force: boolean) => Promise<void>;
  /** Read after the refresh, from the store. */
  readonly visibleRows: () => readonly Exercise[];
  /** Picks the message when a retry's refresh fails: the offline line, or the save failure. */
  readonly isOnline: () => boolean;
}

/** The placeholders the draft's items still reference, in item order, each once. */
export function referencedPending(draft: Draft, pending: ReadonlyMap<string, PendingExercise>): string[] {
  const seen = new Set<string>();
  for (const item of draft.items) if (pending.has(item.exerciseId)) seen.add(item.exerciseId);
  return [...seen];
}

/** The body with every mapped exercise id replaced; the input is not changed. */
export function withExerciseIds(body: RoutineWriteInput, ids: ReadonlyMap<string, string>): RoutineWriteInput {
  return { ...body, items: body.items.map((item) => (ids.has(item.exerciseId) ? { ...item, exerciseId: ids.get(item.exerciseId)! } : item)) };
}

function failureOf(error: unknown, name: string): PreparedBody {
  if (error instanceof ApiError) {
    // The exercise writes' one classifier (deferred minor 35); the import keeps its own wording.
    const kind = classifyExerciseError(error);
    if (kind === "network") return { ok: false, message: OFFLINE_SAVE, requestId: null };
    if (kind === "limit") return { ok: false, message: EXERCISE_LIMIT_MESSAGE, requestId: null };
    if (kind === "rate-limited") return { ok: false, message: RATE_LIMITED, requestId: null };
    // Minor 1333 (refactor 2 PR 3a): a failure the import has no sentence for (a reply it can't read, an unexpected
    // 4xx: the classifier's `unknown`) is reported; every other kind (the network, a 401, a 404, a 422, a 429, a 5xx,
    // the limit and the exercise slugs) is expected.
    if (kind === "unknown") reportError(error, { source: "routine-import", op: "create-exercise-import" });
    return { ok: false, message: createFailed(name), requestId: error.requestId };
  }
  reportError(error, { source: "routine-import", op: "create-exercise" });
  return { ok: false, message: createFailed(name), requestId: null };
}

/**
 * Spec 10.4 AC31–AC33, D17: Save's first half for an import. Creates each pending exercise an item still
 * references — one at a time, in first-appearance order, online-only (`createCustom` is a direct POST) —
 * then swaps the placeholder ids for the created ids in the request body only (the draft keeps its
 * placeholders). The session's `CreatedExerciseLedger`, keyed by placeholder, makes a retry reuse what an earlier
 * attempt created. A retry first refreshes the exercise list, and stops with a message when it can't (minor 821).
 */
export async function prepareImportBody(
  args: {
    body: RoutineWriteInput;
    draft: Draft;
    pending: ReadonlyMap<string, PendingExercise>;
    ledger: CreatedExerciseLedger;
    /** The routine list is at ROUTINES_PER_USER_MAX: say so and create nothing (no leftovers). */
    atLimit: boolean;
    /** Aborted when the owner leaves the editor mid-Save: no further exercise is created. */
    signal?: AbortSignal;
  },
  deps: SaveImportDeps,
): Promise<PreparedBody> {
  const { body, draft, pending, ledger, atLimit, signal } = args;
  if (atLimit) return { ok: false, message: LIMIT_MESSAGE, requestId: null };
  const attempt = ledger.startAttempt(deps.visibleRows());
  // An earlier attempt's response may have been lost: look at the list again before creating anything.
  if (attempt.retry) {
    try {
      await deps.refresh(true);
    } catch (error) {
      // Minor 821 / #418: without a fresh list a retry could make an exercise twice, so stop and say so, as the
      // Hevy pairing's save does. A network failure is offline even when the device says online (a weak signal),
      // and a server failure shows the refresh's request id (minors 1190, 1193).
      const offline = !deps.isOnline() || (error instanceof CatalogRefreshError && error.network);
      return {
        ok: false,
        message: offline ? OFFLINE_SAVE : SAVE_FAILED,
        requestId: !offline && error instanceof CatalogRefreshError ? error.requestId : null,
      };
    }
  }
  // On a retry, what is in the list now: a recorded exercise deleted elsewhere is not reused, and a create
  // whose response was lost is found by its name.
  // A name with no letter or digit is found by its exact trimmed name only (#444), so "???" never matches "!!!".
  const index = catalogNameIndex(attempt.retry ? deps.visibleRows() : []);

  const ids = new Map<string, string>();
  for (const placeholder of referencedPending(draft, pending)) {
    if (signal?.aborted) return { ok: false, message: "", requestId: null };
    const { input } = pending.get(placeholder)!;
    const reused = ledger.resolve(placeholder, input.name, index, attempt);
    if (reused !== undefined) {
      ids.set(placeholder, reused);
      continue;
    }
    try {
      const created = await deps.createCustom(input);
      ledger.record(placeholder, created.id, input.name);
      ids.set(placeholder, created.id);
    } catch (error) {
      return failureOf(error, input.name);
    }
  }
  return { ok: true, body: withExerciseIds(body, ids) };
}
