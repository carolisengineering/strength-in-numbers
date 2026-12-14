import { act, renderHook, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { makeExercise } from "../test/catalogFixtures";
import { classifyExerciseError } from "../features/exercises/exerciseErrors";
import { exercisePath } from "../features/exercises/paths";
import { catalog, pushA } from "../test/routineFixtures";
import { classifyRoutineError } from "../features/routines/routineErrors";
import { resolveEditFailure, type EditOperation } from "../features/workouts/edit/editFailure";
import { resolveSectionFailure, type SectionFailureOp } from "../features/workouts/sections/resolveSectionFailure";
import { resolveFailure, type Operation } from "../features/workouts/sessionErrors";
import { useBeginWorkout } from "../features/workouts/useBeginWorkout";
import { auth } from "../test/authStub";
import { observability } from "../test/observabilityStub";
import { PROBLEM_BASE } from "../test/problemBase";
import { createWorkoutFake, problemResponse } from "../test/workoutFake";
import { makeProgressPoint, routineId } from "../test/workoutFixtures";
import { cleanupApp, fakeClient, makeQueryClient, prepareApp, renderApp, wrapperWith } from "../test/workoutHarness";
import { ApiError } from "./problem";
import { classifyApiError } from "./classifyError";
import { reportUnexpected } from "../observability/reportUnexpected";

afterEach(() => {
  cleanupApp();
});

const rateLimited = () =>
  new ApiError({ status: 429, type: `${PROBLEM_BASE}rate-limited`, title: "Too Many Requests", requestId: "req-429", retryAfterMs: 30_000 });

const retry = (text: string) => ({ type: "retry", text, requestId: "req-429" });
const message = (text: string, retryOffered: boolean) => ({ type: "message", text, requestId: "req-429", retry: retryOffered });
const UNCONFIRMED = "Couldn't confirm that exercise was added — check your workout before adding it again";
const SECTION_RATE = { type: "rate-limited", text: "Too many changes in a short time — try again in 30 seconds", report: false };

// Refactor 2 PR 3a §3.3: what each screen shows for a 429 today, pinned before `rate-limited` joins the shared
// classifier and unchanged after it (review focus 4).
describe("refactor 2 PR 3a §3.3 — a 429 shows the sentence it showed before the rate-limited kind", () => {
  it.each<[Operation, object]>([
    ["add-exercise", { type: "unconfirmed", text: UNCONFIRMED, requestId: "req-429" }],
    ["move-exercise", retry("Couldn't move that exercise — try again")],
    ["remove-exercise", retry("Couldn't remove that exercise — try again")],
    ["create-set", retry("Couldn't log set — try again")],
    ["update-set", retry("Couldn't save the set — try again")],
    ["update-note", retry("Couldn't save the note — try again")],
    ["delete-set", retry("Couldn't delete the set — try again")],
    ["discard", retry("Couldn't discard the workout — try again")],
    ["regroup", retry("Couldn't change the superset — try again")],
  ])("the live screen's %s", (op, expected) => {
    expect(resolveFailure(op, rateLimited())).toEqual(expected);
  });

  it.each<[EditOperation, object]>([
    ["create-set", message("Couldn't add the set — try again", false)],
    ["update-set", message("Couldn't save the set — try again", false)],
    ["delete-set", message("Couldn't delete the set — try again", false)],
    ["remove-exercise", message("Couldn't remove that exercise — try again", true)],
    ["add-exercise", { type: "unconfirmed", text: UNCONFIRMED, requestId: "req-429" }],
    ["move-exercise", message("Couldn't move that exercise — try again", true)],
    ["regroup", message("Couldn't change the superset — try again", false)],
    ["delete-workout", message("Couldn't delete the workout — try again", true)],
    ["update-details", message("Couldn't save the details — try again", false)],
    ["update-note", message("Couldn't save the note — try again", false)],
  ])("the edit screen's %s", (op, expected) => {
    expect(resolveEditFailure(op, rateLimited())).toEqual(expected);
  });

  it.each<SectionFailureOp>(["add-section", "update-section", "remove-section", "set-section"])("a section's %s", (op) => {
    expect(resolveSectionFailure(op, rateLimited(), { offlineText: "offline" })).toEqual(SECTION_RATE);
  });

  it("History's first page", async () => {
    const fake = createWorkoutFake({ finished: [] });
    fake.failNext({ method: "GET", path: /^\/v1\/workouts$/ }, () => problemResponse(429, "rate-limited"));
    prepareApp({ auth, fake });
    renderApp("/app/history");
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't load your history");
  });

  it("an exercise page's chart", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 9, 8, 12) });
    try {
      const id = "10000000-0000-4000-8000-0000000000b1";
      const bench = makeExercise({ id, name: "Barbell bench press", ownerUserId: null });
      const points = [makeProgressPoint({ localDate: "2026-09-01" }), makeProgressPoint({ localDate: "2026-10-06" })];
      const fake = createWorkoutFake({ records: [], usage: [{ rootId: id, lastLoggedOn: "2026-10-06" }], progress: { [id]: points } });
      fake.failNext({ method: "GET", path: /^\/v1\/progress\/exercises\// }, () => problemResponse(429, "rate-limited"));
      prepareApp({ auth, fake, catalog: [bench] });
      renderApp(exercisePath(id));
      expect(await screen.findByText("Couldn't load this chart")).toBeInTheDocument();
      expect(screen.queryByTestId("not-found")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("Start empty workout", async () => {
    const fake = createWorkoutFake({ active: null });
    fake.failNext({ method: "POST", path: /\/v1\/workouts$/ }, () => problemResponse(429, "rate-limited"));
    prepareApp({ auth, fake });
    const { user } = renderApp("/app/workouts");
    await user.click(await screen.findByRole("button", { name: "Start empty workout" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't start your workout — try again.");
  });

  it("a routine's Start this routine", async () => {
    const fake = createWorkoutFake({ catalog, routines: [pushA] });
    fake.failNext({ method: "POST", path: /^\/v1\/workouts$/ }, () => problemResponse(429, "rate-limited"));
    prepareApp({ auth, catalog, fake });
    const { user } = renderApp(`/app/workouts/routines/${routineId(1)}`);
    await user.click(await screen.findByRole("button", { name: "Start this routine" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't start your workout — try again.");
  });

  it("useBeginWorkout's outcome", async () => {
    const start = vi.fn().mockRejectedValue(rateLimited());
    const client = fakeClient({ start, getActive: async () => null });
    const { result } = renderHook(() => useBeginWorkout(), { wrapper: wrapperWith(makeQueryClient(), client) });
    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.begin();
    });
    // A failure, not a resume or a block: both Start buttons above draw its sentence.
    expect(outcome).toMatchObject({ kind: "failed", failure: { requestId: "req-429" } });
  });
});

const api = (status: number, slug?: string) =>
  new ApiError({
    status,
    type: slug === undefined ? "about:blank" : `${PROBLEM_BASE}${slug}`,
    title: "t",
    requestId: "req-1",
    errors: slug === "exercise-retired" ? [{ path: "items.2.exerciseId", message: "m" }] : [],
  });

const INPUTS: readonly [string, () => unknown][] = [
  ["a plain Error", () => new Error("x")],
  ["network", () => ApiError.network("req-1", new Error("down"))],
  ["400", () => api(400)],
  ["401", () => api(401)],
  ["403", () => api(403)],
  ["403 exercise-immutable", () => api(403, "exercise-immutable")],
  ["404", () => api(404, "not-found")],
  ...["routine-name-taken", "routine-limit", "exercise-retired", "exercise-type-locked", "exercise-limit-reached", "exercise-immutable-use-fork", "something-new"].map(
    (slug): [string, () => unknown] => [`409 ${slug}`, () => api(409, slug)],
  ),
  ["418", () => api(418)],
  ["422", () => api(422, "validation-error")],
  ["429", () => api(429, "rate-limited")],
  ["500", () => api(500)],
  ["503", () => api(503)],
];

const routine = (kind: string, requestId: string | null = "req-1", extra: object = {}) => ({ kind, requestId, fieldErrors: [], retiredIndexes: [], ...extra });

const ROUTINE_RESULTS: Readonly<Record<string, object>> = {
  "a plain Error": routine("unknown", null),
  network: routine("network"),
  "400": routine("unknown"),
  "401": routine("unauthenticated"),
  "403": routine("unknown"),
  "403 exercise-immutable": routine("unknown"),
  "404": routine("not-found"),
  "409 routine-name-taken": routine("name-taken"),
  "409 routine-limit": routine("limit"),
  "409 exercise-retired": routine("retired", "req-1", { fieldErrors: [{ path: "items.2.exerciseId", message: "m" }], retiredIndexes: [2] }),
  "409 exercise-type-locked": routine("unknown"),
  "409 exercise-limit-reached": routine("unknown"),
  "409 exercise-immutable-use-fork": routine("unknown"),
  "409 something-new": routine("unknown"),
  "418": routine("unknown"),
  "422": routine("validation"),
  "429": routine("rate-limited"),
  "500": routine("server"),
  "503": routine("server"),
};

const EXERCISE_RESULTS: Readonly<Record<string, string>> = {
  "a plain Error": "unknown",
  network: "network",
  "400": "unknown",
  "401": "unauthenticated",
  "403": "unknown",
  "403 exercise-immutable": "built-in",
  "404": "gone",
  "409 routine-name-taken": "unknown",
  "409 routine-limit": "unknown",
  "409 exercise-retired": "gone",
  "409 exercise-type-locked": "type-locked",
  "409 exercise-limit-reached": "limit",
  "409 exercise-immutable-use-fork": "built-in",
  "409 something-new": "unknown",
  "418": "unknown",
  "422": "validation",
  "429": "rate-limited",
  "500": "server",
  "503": "server",
};

describe("refactor 2 PR 3a §3.3 — the routines and exercises classifiers answer as they did", () => {
  it.each(INPUTS)("%s", (label, make) => {
    expect(classifyRoutineError(make())).toEqual(ROUTINE_RESULTS[label]);
    expect(classifyExerciseError(make())).toBe(EXERCISE_RESULTS[label]);
  });
});

describe("refactor 2 PR 3a §3.3 — a 429 is rate-limited in the shared classifier", () => {
  it("classifyApiError calls a 429 rate-limited, with its request id", () => {
    expect(classifyApiError(rateLimited())).toEqual({ kind: "rate-limited", requestId: "req-429", fieldErrors: [] });
  });

  it("the shared reporter does not report a 429", () => {
    reportUnexpected("history", "load-history", rateLimited());
    expect(observability.reportError).not.toHaveBeenCalled();
  });
});
