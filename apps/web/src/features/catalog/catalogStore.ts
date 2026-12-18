import {
  ExerciseSchema,
  ExercisesResponse,
  type CreateExercise,
  type Exercise,
  type UpdateExercise,
} from "@sin/core";
import { z } from "zod";

import type { ApiClient } from "../../api/client";
import { isNotFound } from "../../api/notFound";
import { reportError } from "../../observability/reportError";
import type { StorageOp } from "../../observability/reportSources";
import { track } from "../../observability/track";
import type { StorageAdapter } from "../../storage/storage";
import {
  classifySyncFailure,
  mergeCatalogRows,
  refreshFailureOf,
  type CatalogRefreshFailure,
  type SyncFailure,
} from "./catalogSync";
import {
  CATALOG_KEY_PREFIXES,
  CATALOG_REFRESH_STALE_MS,
  MAX_RECENTS,
  catalogKey,
  recentsKey,
} from "./constants";
import type { CatalogState } from "./types";

/**
 * The React-free exercise-catalog store (Spec 06.0 §6.5). It owns the rows,
 * the recents and the sync token, mirrors them into a `StorageAdapter`, and
 * exposes `subscribe` / `getState` — the shape React's `useSyncExternalStore`
 * consumes. Nothing here imports React or touches the DOM.
 */
export interface CatalogStore {
  getState(): CatalogState;
  subscribe(listener: () => void): () => void;
  /** Never rejects — a failure lands in `getState().status`. */
  refresh(force?: boolean): Promise<void>;
  /** Why the last run that ended in `status: "error"` failed; `null` once a run succeeds (minor 1190). */
  lastRefreshFailure(): CatalogRefreshFailure | null;
  /** Rejects with the API client's `ApiError`. */
  createCustom(input: CreateExercise): Promise<Exercise>;
  /** Spec 18.2 AC32: the three writes merge the server's answer like `createCustom`; each rejects with the `ApiError`. */
  updateCustom(id: string, patch: UpdateExercise): Promise<Exercise>;
  forkExercise(id: string): Promise<Exercise>;
  deleteCustom(id: string): Promise<void>;
  recordPick(id: string): void;
}

export interface CatalogStoreDeps {
  api: Pick<ApiClient, "request" | "post" | "patch" | "delete">;
  storage: StorageAdapter;
  userId: string;
  /** Defaults to `Date.now`; tests inject a clock. */
  now?: () => number;
}

const StoredCatalogSchema = z.object({
  version: z.literal(1),
  rows: z.array(ExerciseSchema),
  syncToken: z.string().nullable(),
});

const StoredRecentsSchema = z.object({
  version: z.literal(1),
  ids: z.array(z.string()).max(MAX_RECENTS),
});

type SyncResult =
  | { kind: "ok"; exercises: Exercise[]; syncToken: string }
  | (SyncFailure & { failure: CatalogRefreshFailure });

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

/** Each store made since the last stop, as the function that stops it (minor 1261). */
const liveStores = new Set<() => void>();

/**
 * Test-only, called from `cleanupApp` (minor 1261): stops every store made so far under test. A stopped store writes
 * nothing more, to its state or to storage (a sync's or a write's late answer is dropped), and resolves `refresh()`
 * without sending, so a request still in flight when a test ends can't write the stored catalog into the next test
 * (minor 955's cause). A store made afterwards is live.
 */
export function stopCatalogStoresForTests(): void {
  for (const stop of liveStores) stop();
  liveStores.clear();
}

export function createCatalogStore(deps: CatalogStoreDeps): CatalogStore {
  const { api, storage, userId, now = Date.now } = deps;
  let stopped = false;
  // Only under test (minor 1261, final review): in the app nothing stops a store, and the list would keep each one.
  if (import.meta.env.MODE === "test") {
    liveStores.add(() => {
      stopped = true;
    });
  }
  const CATALOG_KEY = catalogKey(userId);
  const RECENTS_KEY = recentsKey(userId);
  const listeners = new Set<() => void>();

  // AC11 — after the first storage failure the store stops touching storage
  // and runs from memory for the rest of its life, reporting exactly once.
  let storageFailed = false;
  function guarded<T>(op: StorageOp, operation: () => T, fallback: T): T {
    if (storageFailed) return fallback;
    try {
      return operation();
    } catch (error) {
      storageFailed = true;
      reportError(error, { source: "catalog-storage", op });
      return fallback;
    }
  }

  // AC13 — another user's data left by a logout that could not run, or an
  // orphaned older-version key.
  guarded("remove", () => {
    for (const key of storage.keys()) {
      const owned = CATALOG_KEY_PREFIXES.some((prefix) => key.startsWith(prefix));
      if (owned && key !== CATALOG_KEY && key !== RECENTS_KEY) {
        storage.remove(key);
      }
    }
  }, undefined);

  function loadCatalog(): { rows: Exercise[]; syncToken: string | null } {
    const raw = guarded("read", () => storage.get(CATALOG_KEY), null);
    if (raw === null) return { rows: [], syncToken: null };
    const parsed = StoredCatalogSchema.safeParse(parseJson(raw));
    if (parsed.success) {
      return { rows: parsed.data.rows, syncToken: parsed.data.syncToken };
    }
    // AC10 — corrupt or hand-edited: discard; the next refresh is a full pull.
    guarded("remove", () => storage.remove(CATALOG_KEY), undefined);
    track("catalog_reset", { reason: "corrupt" });
    return { rows: [], syncToken: null };
  }

  function loadRecents(): string[] {
    const raw = guarded("read", () => storage.get(RECENTS_KEY), null);
    if (raw === null) return [];
    const parsed = StoredRecentsSchema.safeParse(parseJson(raw));
    if (parsed.success) return parsed.data.ids;
    guarded("remove", () => storage.remove(RECENTS_KEY), undefined);
    return [];
  }

  const loaded = loadCatalog();
  let state: CatalogState = {
    rows: loaded.rows,
    recentIds: loadRecents(),
    syncToken: loaded.syncToken,
    status: "idle",
    lastRefreshAt: null,
  };

  // AC22 — always a new object, so a snapshot comparison sees the change.
  function setState(patch: Partial<CatalogState>): void {
    if (stopped) return; // minor 1261: no write of any kind after the test's cleanup
    state = { ...state, ...patch };
    for (const listener of [...listeners]) listener();
  }

  function persistCatalog(): void {
    if (stopped) return;
    guarded("write", () => {
      storage.set(
        CATALOG_KEY,
        JSON.stringify({ version: 1, rows: state.rows, syncToken: state.syncToken }),
      );
    }, undefined);
  }

  function persistRecents(): void {
    if (stopped) return;
    guarded("write", () => {
      storage.set(RECENTS_KEY, JSON.stringify({ version: 1, ids: state.recentIds }));
    }, undefined);
  }

  // AC15 — the token goes in `since`; `no-store` keeps the browser HTTP cache
  // out of every sync, so the stale-body loop Spec 03.3 §3 describes cannot
  // happen.
  async function syncOnce(since: string | null): Promise<SyncResult> {
    const path =
      since === null
        ? "/v1/exercises"
        : `/v1/exercises?since=${encodeURIComponent(since)}`;
    let body: unknown;
    try {
      body = await api.request(path, { cache: "no-store" });
    } catch (error) {
      return { ...classifySyncFailure(error), failure: refreshFailureOf(error) };
    }
    const parsed = ExercisesResponse.safeParse(body);
    if (!parsed.success) {
      // AC19 — a body we cannot trust is treated as a failed refresh.
      reportError(parsed.error, { source: "catalog-sync-schema", op: "parse-sync" });
      return { kind: "transient", failure: { network: false, requestId: null } };
    }
    return {
      kind: "ok",
      exercises: parsed.data.exercises,
      syncToken: parsed.data.syncToken,
    };
  }

  // Minor 1190: kept beside the state, not in it (`CatalogState` is persisted and compared whole).
  let lastFailure: CatalogRefreshFailure | null = null;

  async function runOnce(): Promise<void> {
    if (stopped) return;
    setState({ status: "loading" });
    const since = state.syncToken;
    let result = await syncOnce(since);
    if (stopped) return; // minor 1261: a late answer after the test's cleanup
    let replace = since === null;

    if (result.kind === "reset") {
      // AC18 — one event, one full pull, old rows stay until it lands.
      track("catalog_reset", { reason: result.reason });
      result = await syncOnce(null);
      if (stopped) return;
      replace = true;
      if (result.kind !== "ok") {
        // Drop the unusable token so the next refresh is a plain full pull.
        lastFailure = result.failure;
        setState({ syncToken: null, status: "error" });
        persistCatalog();
        return;
      }
    }

    if (result.kind === "ok") {
      // AC17 — a delta merges; a full pull replaces. `state.rows` is read
      // here, not before the await, so a row `createCustom` inserted while
      // the request was in flight survives a merge.
      lastFailure = null;
      setState({
        rows: mergeCatalogRows(replace ? [] : state.rows, result.exercises),
        syncToken: result.syncToken,
        status: "idle",
        lastRefreshAt: now(),
      });
      persistCatalog();
      return;
    }

    // AC19 — transient: keep everything, flag the failure.
    lastFailure = result.failure;
    setState({ status: "error" });
  }

  let inFlight: Promise<void> | null = null;
  let followUp: Promise<void> | null = null;

  function start(): Promise<void> {
    const run: Promise<void> = runOnce().finally(() => {
      if (inFlight === run) inFlight = null;
    });
    inFlight = run;
    return run;
  }

  function isFresh(): boolean {
    // AC14 — a failed refresh is never fresh, even inside the window an
    // earlier success opened.
    if (state.lastRefreshAt === null || state.status === "error") return false;
    const elapsed = now() - state.lastRefreshAt;
    // A negative elapsed time means the clock moved backwards: not fresh.
    return elapsed >= 0 && elapsed < CATALOG_REFRESH_STALE_MS;
  }

  // AC14, AC16
  function refresh(force = false): Promise<void> {
    if (stopped) return Promise.resolve(); // minor 1261
    if (force && followUp) return followUp;
    if (inFlight) {
      if (!force) return inFlight;
      // The in-flight request may predate the write that asked for this, so
      // queue exactly one more run behind it.
      followUp = inFlight.then(() => {
        followUp = null;
        return start();
      });
      return followUp;
    }
    if (!force && isFresh()) return Promise.resolve();
    return start();
  }

  // AC21
  function recordPick(id: string): void {
    const recentIds = [id, ...state.recentIds.filter((other) => other !== id)].slice(
      0,
      MAX_RECENTS,
    );
    setState({ recentIds });
    persistRecents();
  }

  // AC23
  async function createCustom(input: CreateExercise): Promise<Exercise> {
    const created = await api.post<Exercise>("/v1/exercises", input, ExerciseSchema);
    setState({ rows: mergeCatalogRows(state.rows, [created]) });
    persistCatalog();
    recordPick(created.id);
    track("custom_exercise_created");
    // Not awaited: the caller has its row already; this lets the sync token
    // catch up with the write.
    void refresh(true);
    return created;
  }

  const exercisePath = (id: string) => `/v1/exercises/${encodeURIComponent(id)}`;

  // Spec 18.2 AC32 — the server's row wins whole (updatedAt included); the forced refresh lets the token catch up.
  async function updateCustom(id: string, patch: UpdateExercise): Promise<Exercise> {
    const updated = await api.patch<Exercise>(exercisePath(id), patch, ExerciseSchema);
    setState({ rows: mergeCatalogRows(state.rows, [updated]) });
    persistCatalog();
    track("custom_exercise_updated", { typeChanged: "modality" in patch });
    void refresh(true);
    return updated;
  }

  // Bodiless (Spec 18.2 D6): the copy is edited afterwards. Its arrival hides the built-in (`visibleRows`).
  async function forkExercise(id: string): Promise<Exercise> {
    const copy = await api.post<Exercise>(`${exercisePath(id)}/fork`, undefined, ExerciseSchema);
    setState({ rows: mergeCatalogRows(state.rows, [copy]) });
    persistCatalog();
    recordPick(copy.id);
    track("custom_exercise_forked");
    void refresh(true);
    return copy;
  }

  // A row this store doesn't hold (another device removed it) still resolves. Telemetry is the hook's
  // (it knows the routine count).
  async function deleteCustom(id: string): Promise<void> {
    try {
      await api.delete(exercisePath(id));
    } catch (error) {
      // A 404 is "already gone" (Spec 18.2 AC50): drop the row now rather than wait for the refresh.
      if (!isNotFound(error)) throw error;
    }
    const row = state.rows.find((r) => r.id === id);
    if (row) {
      setState({ rows: mergeCatalogRows(state.rows, [{ ...row, isActive: false }]) });
      persistCatalog();
    }
    void refresh(true);
  }

  return {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    refresh,
    lastRefreshFailure: () => lastFailure,
    createCustom,
    updateCustom,
    forkExercise,
    deleteCustom,
    recordPick,
  };
}
