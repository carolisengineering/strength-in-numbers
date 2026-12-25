import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { createMemoryRouter, RouterProvider } from "react-router";
import { vi } from "vitest";
import type { Exercise } from "@sin/core";
import { routes } from "../app/router";
import { resetConfigCache } from "../config";
import { stopCatalogStoresForTests } from "../features/catalog/catalogStore";
import { catalogKey } from "../features/catalog/constants";
import { clearUserData } from "../storage/clearUserData";
import { localStorageAdapter } from "../storage/storage";
import { EditWorkoutClientContext, WorkoutClientContext } from "../features/workouts/queries";
import { resetDeletedHereForTests } from "../features/workouts/summaryEntry";
import { resetScrolledRefusalsForTests } from "../features/workouts/refusalScroll";
import type { WorkoutClient } from "../features/workouts/workoutClient";
import type { AuthState } from "./authStub";
import { API_BASE_URL, ME, USER_ID, makeTestQueryClient, stubWebEnv } from "./env";
import { server } from "./msw/server";
import { catalogHandlers, createWorkoutFake, type WorkoutFake, type WorkoutFakeOptions } from "./workoutFake";
import { makeWorkoutDetail, type ExerciseSpec, type WorkoutDetailOptions } from "./workoutFixtures";

/** The app's real query defaults (AppRoot.tsx), so cache seeding behaves as it does in production. */
export function makeQueryClient(): QueryClient {
  return makeTestQueryClient({ staleTime: 30_000 });
}

/** A `WorkoutClient` whose every operation throws unless the test overrides it. */
export function fakeClient(overrides: Partial<WorkoutClient> = {}): WorkoutClient {
  const unexpected = (name: string) => () => Promise.reject(new Error(`unexpected WorkoutClient.${name}()`));
  return {
    getActive: unexpected("getActive"),
    getById: unexpected("getById"),
    start: unexpected("start"),
    finish: unexpected("finish"),
    finishOrQueue: unexpected("finishOrQueue"),
    deleteWorkout: unexpected("deleteWorkout"),
    addExercise: unexpected("addExercise"),
    updateWorkoutExercise: unexpected("updateWorkoutExercise"),
    removeExercise: unexpected("removeExercise"),
    createSet: unexpected("createSet"),
    updateSet: unexpected("updateSet"),
    deleteSet: unexpected("deleteSet"),
    setExerciseNote: unexpected("setExerciseNote"),
    updateWorkout: unexpected("updateWorkout"),
    addSection: unexpected("addSection"),
    updateSection: unexpected("updateSection"),
    removeSection: unexpected("removeSection"),
    setExerciseSection: unexpected("setExerciseSection"),
    putRoundTime: unexpected("putRoundTime"),
    deleteRoundTime: unexpected("deleteRoundTime"),
    putResult: unexpected("putResult"),
    deleteResult: unexpected("deleteResult"),
    ...overrides,
  } as WorkoutClient;
}

/** A hook/component wrapper: a QueryClient plus an injected `WorkoutClient` (and edit mode's REST client, Spec 18.0). */
export function wrapperWith(queryClient: QueryClient, client: WorkoutClient, editClient: WorkoutClient = client) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>
        <WorkoutClientContext.Provider value={client}>
          <EditWorkoutClientContext.Provider value={editClient}>{children}</EditWorkoutClientContext.Provider>
        </WorkoutClientContext.Provider>
      </QueryClientProvider>
    );
  };
}

export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

// ---- whole-app rendering ------------------------------------------------------------------------
// The standard `auth` and `useAuth0` mock are registered in `test/setup.ts` (`auth` from `test/authStub`); a file
// with a different state mocks `@auth0/auth0-react` itself, which wins. Either way the file passes its `auth` in here.

/** The shared stub's shape, so a file's own auth state can't drift from it (minor 958). */
export type AuthStub = { state: AuthState };

export interface PrepareAppOptions {
  auth: AuthStub;
  fake: WorkoutFake;
  /** Catalog rows: seeded into storage (instantly visible) and served by the catalog endpoints. */
  catalog?: Exercise[];
  unitPreference?: "kg" | "lb";
}

/** Call at the start of a test (after creating its fake). Pair with `cleanupApp()` in `afterEach`. */
export function prepareApp({ auth, fake, catalog = [], unitPreference = "kg" }: PrepareAppOptions): void {
  stubWebEnv();
  // Through the StorageAdapter seam: Spec 04.0 AC7's source scan forbids any other module naming the
  // browser storage globals.
  const storage = localStorageAdapter();
  clearUserData(storage);
  storage.set(catalogKey(USER_ID), JSON.stringify({ version: 1, rows: catalog, syncToken: "1.100" }));
  auth.state.isLoading = false;
  auth.state.isAuthenticated = true;
  auth.state.loginWithRedirect = vi.fn();
  auth.state.logout = vi.fn();
  auth.state.getAccessTokenSilently = vi.fn().mockResolvedValue("test-token");
  server.use(
    // The fake first: with `serveExercises` it answers /v1/exercises itself (no other overlap).
    ...fake.handlers,
    ...catalogHandlers(catalog),
    http.get(`${API_BASE_URL}/v1/me`, () =>
      HttpResponse.json({ ...ME, unitPreference }),
    ),
  );
}

export function cleanupApp(): void {
  stopCatalogStoresForTests(); // minor 1261: first, so a sync still in flight can't write after the clear below
  clearUserData(localStorageAdapter());
  resetConfigCache();
  resetDeletedHereForTests(); // minor 770's set lives for the page load, which in tests is the whole file
  resetScrolledRefusalsForTests(); // minor 699: so does minor 637's
  vi.unstubAllEnvs();
}

export interface LiveSessionOptions {
  /** The live workout's exercises (shorthand for `detail: { exercises }`; wins over `detail.exercises`). */
  exercises?: ExerciseSpec[];
  /** The live workout, as `makeWorkoutDetail` options. */
  detail?: WorkoutDetailOptions;
  /** Seeded into storage and served by the catalog endpoints, as `prepareApp`'s `catalog`; also given to the fake. */
  catalog?: Exercise[];
  /** Defaults to `"kg"`, as `prepareApp`'s does. */
  unitPreference?: "kg" | "lb";
  /**
   * The rest of the fake's options, spread after `catalog` (so a different API catalog goes here); never `active`,
   * which is the built workout (minor 941).
   */
  fakeOptions?: Omit<Partial<WorkoutFakeOptions>, "active">;
}

/**
 * Start a test on the live workout screen: builds the fake around one active workout, calls `prepareApp`, renders
 * `/app/workouts` and waits for its "Workout" heading. A file whose start does anything else keeps its own `setup()`.
 * Pair with `cleanupApp()` in `afterEach`.
 */
export async function startLiveSession(auth: AuthStub, options: LiveSessionOptions = {}) {
  const { exercises, detail, catalog, unitPreference, fakeOptions } = options;
  const active = makeWorkoutDetail({ ...detail, ...(exercises === undefined ? {} : { exercises }) });
  const fake = createWorkoutFake({ active, ...(catalog === undefined ? {} : { catalog }), ...fakeOptions });
  prepareApp({ auth, fake, catalog, unitPreference });
  const app = renderApp("/app/workouts");
  await screen.findByRole("heading", { name: "Workout" });
  return { fake, active, ...app };
}

/**
 * Render the real route table at `path`, inside the real providers; `state` is the entry's router state (Spec 06.7).
 * `entries`: history entries below `path`, oldest first; the router starts on `path`, so Back goes to the last of them (minor 846).
 */
export function renderApp(
  path: string,
  state?: unknown,
  options: { entries?: readonly string[]; prime?: (queryClient: QueryClient) => void } = {},
) {
  const queryClient = makeQueryClient();
  // Minor 1357: answers written before the first render, so a test can see what the first commit draws.
  options.prime?.(queryClient);
  const entries = options.entries ?? [];
  const pathEntry = state === undefined ? path : { pathname: path, state };
  const router = createMemoryRouter(routes, { initialEntries: [...entries, pathEntry], initialIndex: entries.length });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { router, queryClient, user: userEvent.setup() };
}
