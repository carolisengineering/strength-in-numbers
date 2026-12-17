import { onlineManager, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Exercise } from "@sin/core";

import { routes } from "../../../app/router";
import { exerciseId, makeExercise } from "../../../test/catalogFixtures";
import { API_BASE_URL } from "../../../test/catalogHarness";
import { server } from "../../../test/msw/server";
import { catalog } from "../../../test/routineFixtures";
import { createWorkoutFake, problemResponse } from "../../../test/workoutFake";
import { makeRoutine, makeSet, makeWorkoutDetail, routineId } from "../../../test/workoutFixtures";
import { cleanupApp, deferred, makeQueryClient, prepareApp, renderApp } from "../../../test/workoutHarness";
import { importNoticeText } from "../import/messages";
import { ADJUSTED_NOTICE, LOAD_ONE_FAILED } from "../messages";
import { EDITOR_FROM_BACK, routineFromWorkoutPath } from "../paths";
import { WORKOUT_KEYS } from "../../workouts/queries";
import { exercisesLeftOut, FROM_WORKOUT_NOTICE, sectionJoined, WORKOUT_LOAD_FAILED } from "./messages";
import { auth } from "../../../test/authStub";
import { USER_ID } from "../../../test/env";
import { catalogKey } from "../../catalog/constants";

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  cleanup();
  cleanupApp();
  onlineManager.setOnline(true);
});

type Detail = Parameters<typeof makeWorkoutDetail>[0];

const finished = (over: Detail = {}) =>
  makeWorkoutDetail({
    title: "Leg day",
    notes: "Felt good",
    startedAt: "2026-10-02T18:02:00.000Z",
    endedAt: "2026-10-02T19:00:00.000Z",
    sections: [{ name: "Strength", notes: "Heavy" }],
    exercises: [
      { modality: "weight_reps", name: "Overhead Press", exerciseId: exerciseId(3), sets: [makeSet({ setNumber: 1 })] },
      {
        modality: "weight_reps",
        name: "Bench Press",
        exerciseId: exerciseId(1),
        sectionIndex: 0,
        sets: [makeSet({ setNumber: 1, setType: "warmup", reps: 10, weight: 45, weightUnit: "lb" }), makeSet({ setNumber: 2, reps: 8, weight: 95, weightUnit: "lb" })],
      },
      { modality: "weight_reps", name: "Barbell Row", exerciseId: exerciseId(2), sectionIndex: 0, sets: [makeSet({ setNumber: 1 })] },
    ],
    ...over,
  });

interface StartOptions {
  workout?: ReturnType<typeof finished>;
  rows?: Exercise[];
  routines?: ReturnType<typeof makeRoutine>[];
}

function start({ workout = finished(), rows = [...catalog], routines = [] }: StartOptions = {}) {
  const fake = createWorkoutFake({ finished: [workout], active: null, catalog: rows, routines });
  prepareApp({ auth, fake, catalog: rows });
  const writes = () => fake.requests.filter((r) => r.method !== "GET");
  return { fake, workout, writes };
}

const open = (id: string) => renderApp(routineFromWorkoutPath(id));
/** The loading and failure states carry the same heading, so the editor is "the Name field is there". */
const editor = () => screen.findByLabelText("Name");
const editorShown = () => screen.queryByLabelText("Name") !== null;
const rowNames = () => [...document.querySelectorAll<HTMLElement>("li[data-name]")].map((li) => li.dataset.name);
const nameField = () => screen.getByLabelText("Name") as HTMLInputElement;
const alerts = () => screen.queryAllByRole("alert").map((a) => a.textContent);

describe("10.9 AC1 — the editor opens pre-filled, with nothing sent", () => {
  it("shows the name, note, sections and exercises of the workout, and the info line", async () => {
    const { workout, writes } = start();
    open(workout.id);
    await editor();
    expect(nameField()).toHaveValue("Leg day");
    expect(rowNames()).toEqual(["Overhead Press", "Bench Press", "Barbell Row"]);
    const strength = screen.getByRole("region", { name: "Strength" });
    expect(within(strength).getByText("Heavy")).toBeInTheDocument();
    expect(within(strength).getAllByRole("listitem").map((li) => li.dataset.name)).toEqual(["Bench Press", "Barbell Row"]);
    expect(screen.getAllByRole("status")[0]).toHaveTextContent(FROM_WORKOUT_NOTICE);
    expect(alerts()).toEqual([]);
    expect(writes()).toEqual([]);
  });

  it("the info line can be dismissed", async () => {
    const { workout } = start();
    const { user } = open(workout.id);
    await editor();
    await user.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText(FROM_WORKOUT_NOTICE)).toBeNull();
  });
});

describe("10.9 AC6 — the catalog decides which exercises come along", () => {
  it("waits for the catalog to sync before it maps", async () => {
    const { workout } = start();
    const held = deferred<void>();
    server.use(
      http.get(`${API_BASE_URL}/v1/exercises`, async () => {
        await held.promise;
        return HttpResponse.json({ exercises: catalog, syncToken: "1.100" });
      }),
    );
    open(workout.id);
    expect(await screen.findByText("Loading your workout…")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Loading your workout…"));
    expect(editorShown()).toBe(false);
    held.resolve();
    await editor();
    expect(rowNames()).toHaveLength(3);
  });

  it("leaves out an exercise the synced catalog lacks, and names it", async () => {
    const workout = finished({
      exercises: [
        { modality: "weight_reps", name: "Bench Press", exerciseId: exerciseId(1), sets: [makeSet({ setNumber: 1 })] },
        { modality: "weight_reps", name: "Gone Curl", exerciseId: exerciseId(9), sets: [makeSet({ setNumber: 1 })] },
        { modality: "weight_reps", name: "Old Fly", exerciseId: exerciseId(4), sets: [makeSet({ setNumber: 1 })] },
      ],
    });
    start({ workout });
    open(workout.id);
    await editor();
    expect(rowNames()).toEqual(["Bench Press"]);
    expect(alerts()).toEqual([exercisesLeftOut(["Gone Curl", "Old Fly"])]);
  });

  it("maps an edited exercise to the newest copy, through a copy of a copy", async () => {
    const rows = [
      ...catalog,
      makeExercise({ id: exerciseId(20), name: "Bench (mine)", forkedFromExerciseId: exerciseId(1), createdAt: "2026-03-01T00:00:00.000Z" }),
      makeExercise({ id: exerciseId(21), name: "Bench (mine, paused)", forkedFromExerciseId: exerciseId(20), createdAt: "2026-04-01T00:00:00.000Z" }),
    ];
    const { workout } = start({ rows });
    open(workout.id);
    await editor();
    expect(rowNames()).toEqual(["Overhead Press", "Bench (mine, paused)", "Barbell Row"]);
  });

  it("opens with no exercises when every one is missing; Save stays off", async () => {
    const workout = finished({
      exercises: [{ modality: "weight_reps", name: "Gone Curl", exerciseId: exerciseId(9), sectionIndex: 0, sets: [makeSet({ setNumber: 1 })] }],
    });
    start({ workout });
    open(workout.id);
    await editor();
    expect(rowNames()).toEqual([]);
    expect(screen.getByRole("region", { name: "Strength" })).toBeInTheDocument();
    expect(alerts()).toEqual([exercisesLeftOut(["Gone Curl"])]);
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  });

  it("a failed catalog sync shows the load failure with Retry, never an endless Loading", async () => {
    const { workout } = start();
    let fail = true;
    server.use(
      http.get(`${API_BASE_URL}/v1/exercises`, () =>
        fail ? HttpResponse.json({ type: "about:blank", title: "boom", status: 500 }, { status: 500 }) : HttpResponse.json({ exercises: catalog, syncToken: "1.100" }),
      ),
    );
    const { user } = open(workout.id);
    expect(await screen.findByRole("alert")).toHaveTextContent(LOAD_ONE_FAILED);
    expect(editorShown()).toBe(false);
    fail = false;
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await editor();
    expect(rowNames()).toHaveLength(3);
  });
});

describe("10.9 AC5 — a cut shows as a warning above the form", () => {
  it("a 90-character title is cut to 80 and says so", async () => {
    const workout = finished({ title: "T".repeat(90) });
    start({ workout });
    open(workout.id);
    await editor();
    expect(nameField().value).toHaveLength(80);
    expect(alerts()).toEqual([importNoticeText({ code: "name-cut" })]);
  });
});

describe("10.9 AC4 — a time exercise saves with its set count and no time", () => {
  it("three logged holds become three rows of type only, and the server takes them", async () => {
    const plank = makeExercise({ id: exerciseId(5), name: "Plank", modality: "duration" });
    const hold = (setNumber: number) => makeSet({ setNumber, reps: null, weight: null, weightUnit: null, weightKg: null, durationS: 60 });
    const workout = finished({
      sections: [],
      exercises: [{ modality: "duration", name: "Plank", exerciseId: exerciseId(5), sets: [hold(1), hold(2), hold(3)] }],
    });
    const { fake, writes } = start({ workout, rows: [...catalog, plank] });
    const { user, router } = open(workout.id);
    await editor();
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/app\/workouts\/routines\/[0-9a-f-]{36}$/));
    const body = writes()[0]!.body as { items: { sets?: Record<string, unknown>[] }[] };
    expect(body.items[0]!.sets).toHaveLength(3);
    for (const row of body.items[0]!.sets!) {
      expect(row).not.toHaveProperty("durationS");
      expect(row["weight"] ?? null).toBeNull();
      expect(row["repsLow"] ?? null).toBeNull();
    }
    expect([...fake.state.routines.values()][0]!.items[0]!.sets).toHaveLength(3);
  });
});

describe("10.9 AC7 — the routine's name", () => {
  it("with no title it is Workout and the workout's date", async () => {
    const workout = finished({ title: null, localDate: `${new Date().getFullYear()}-10-02` });
    start({ workout });
    open(workout.id);
    await editor();
    expect(nameField()).toHaveValue("Workout Oct 2");
  });

  it("adds the year when the workout is from another year", async () => {
    const workout = finished({ title: null, localDate: "2020-10-02" });
    start({ workout });
    open(workout.id);
    await editor();
    expect(nameField()).toHaveValue("Workout Oct 2, 2020");
  });

  it("a workout started from a routine takes that routine's name, made free", async () => {
    const workout = finished({ title: null, routineName: "Push Day" });
    start({ workout, routines: [makeRoutine({ id: routineId(1), name: "Push Day" })] });
    open(workout.id);
    await editor();
    expect(nameField()).toHaveValue("Push Day (2)");
  });

  it("a routines list that fails to load does not block the editor", async () => {
    const { workout, fake } = start({ routines: [makeRoutine({ id: routineId(1), name: "Leg day" })] });
    fake.failNext({ method: "GET", path: /^\/v1\/routines$/ }, () => problemResponse(500, "internal"), 20);
    open(workout.id);
    await editor();
    expect(nameField()).toHaveValue("Leg day");
  });

  it("a title another routine already has gets (2)", async () => {
    const { workout } = start({ routines: [makeRoutine({ id: routineId(1), name: "leg day" })] });
    open(workout.id);
    await editor();
    expect(nameField()).toHaveValue("Leg day (2)");
  });

  it("a title ending in (2) that another routine has counts on to (3) (#450)", async () => {
    const { workout } = start({ workout: finished({ title: "Push Day (2)" }), routines: [makeRoutine({ id: routineId(1), name: "Push Day (2)" })] });
    open(workout.id);
    await editor();
    expect(nameField()).toHaveValue("Push Day (3)");
  });
});

describe("10.9 AC11 — a broken superset shows the adjusted notice", () => {
  it("a superset whose other member is gone", async () => {
    const workout = finished({
      sections: [],
      exercises: [
        { modality: "weight_reps", name: "Bench Press", exerciseId: exerciseId(1), supersetGroup: 1, sets: [makeSet({ setNumber: 1 })] },
        { modality: "weight_reps", name: "Gone Curl", exerciseId: exerciseId(9), supersetGroup: 1, sets: [makeSet({ setNumber: 1 })] },
      ],
    });
    start({ workout });
    open(workout.id);
    await editor();
    expect(screen.getByText(ADJUSTED_NOTICE)).toBeInTheDocument();
  });

  it("an intact superset shows none", async () => {
    const workout = finished({
      sections: [],
      exercises: [
        { modality: "weight_reps", name: "Bench Press", exerciseId: exerciseId(1), supersetGroup: 1, sets: [makeSet({ setNumber: 1 })] },
        { modality: "weight_reps", name: "Barbell Row", exerciseId: exerciseId(2), supersetGroup: 1, sets: [makeSet({ setNumber: 1 })] },
      ],
    });
    start({ workout });
    open(workout.id);
    await editor();
    expect(screen.queryByText(ADJUSTED_NOTICE)).toBeNull();
  });
});

describe("10.9 AC8 — Save, leaving and reload", () => {
  it("Save sends one create, not a one-off, with a row per logged set, and lands on the routine", async () => {
    const { workout, fake, writes } = start();
    const { user, router } = open(workout.id);
    await editor();
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/app\/workouts\/routines\/[0-9a-f-]{36}$/));
    expect(writes().map((r) => `${r.method} ${r.path}`)).toEqual(["POST /v1/routines"]);
    const body = writes()[0]!.body as { name: string; oneOff?: boolean; items: { exerciseId: string; sets?: unknown[] }[] };
    expect(body.oneOff).toBeUndefined();
    expect(body.name).toBe("Leg day");
    expect(body.items.map((i) => i.exerciseId)).toEqual([exerciseId(3), exerciseId(1), exerciseId(2)]);
    expect(body.items[1]!.sets).toEqual([
      { setType: "warmup", repsLow: 10, repsHigh: 10, weight: 45, weightUnit: "lb" },
      { setType: "working", repsLow: 8, repsHigh: 8, weight: 95, weightUnit: "lb" },
    ]);
    const created = [...fake.state.routines.values()];
    expect(created).toHaveLength(1);
    expect(created[0]!.oneOffUntil).toBeNull();
    expect(router.state.location.pathname).toBe(`/app/workouts/routines/${created[0]!.id}`);
  });

  it("leaving with the draft unsaved asks first", async () => {
    const { workout } = start();
    const { user, router } = open(workout.id);
    await editor();
    await user.click(screen.getByRole("link", { name: "History" }));
    const dialog = await screen.findByRole("dialog", { name: "Discard changes?" });
    expect(router.state.location.pathname).toBe(routineFromWorkoutPath(workout.id));
    await user.click(within(dialog).getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/app/history"));
  });

  it("Cancel goes back to the summary it came from", async () => {
    const { workout, writes } = start();
    const summary = `/app/history/${workout.id}`;
    const router = createMemoryRouter(routes, {
      initialEntries: [summary, { pathname: routineFromWorkoutPath(workout.id), state: EDITOR_FROM_BACK }],
      initialIndex: 1,
    });
    render(
      <QueryClientProvider client={makeQueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    const user = userEvent.setup();
    await editor();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(within(await screen.findByRole("dialog", { name: "Discard changes?" })).getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(router.state.location.pathname).toBe(summary));
    expect(router.state.historyAction).toBe("POP");
    expect(writes()).toEqual([]);
  });

  it("a reload builds the same draft again", async () => {
    const { workout } = start();
    open(workout.id);
    await editor();
    const first = { name: nameField().value, rows: rowNames() };
    cleanup();
    open(workout.id);
    await editor();
    expect({ name: nameField().value, rows: rowNames() }).toEqual(first);
  });
});

describe("10.9 AC6, AC8 — the draft is built from what the server has now, once", () => {
  function renderWith(path: string, seed: (client: ReturnType<typeof makeQueryClient>) => void) {
    const queryClient = makeQueryClient();
    seed(queryClient);
    const router = createMemoryRouter(routes, { initialEntries: [path] });
    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    return { queryClient, router, user: userEvent.setup() };
  }

  it("an old cached copy of the workout is not used: the editor waits for the fresh read", async () => {
    const { workout } = start();
    const old = { ...workout, title: "Old title", exercises: workout.exercises.slice(0, 1) };
    const held = deferred<void>();
    server.use(
      http.get(`${API_BASE_URL}/v1/workouts/${workout.id}`, async () => {
        await held.promise;
        return HttpResponse.json(workout);
      }),
    );
    renderWith(routineFromWorkoutPath(workout.id), (client) => client.setQueryData(WORKOUT_KEYS.detail(workout.id), old, { updatedAt: Date.now() - 120_000 }));
    expect(await screen.findByText("Loading your workout…")).toBeInTheDocument();
    // A real wait, not `quiet()`: the workout read is held open here.
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(editorShown()).toBe(false);
    held.resolve();
    await editor();
    expect(nameField()).toHaveValue("Leg day");
    expect(rowNames()).toHaveLength(3);
  });

  it("the editor stays when the workout is deleted elsewhere while the lifter edits", async () => {
    const { workout, fake } = start();
    const { queryClient, user } = open(workout.id);
    await editor();
    await user.clear(nameField());
    await user.type(nameField(), "Mine");
    fake.state.finished.delete(workout.id);
    await act(() => queryClient.refetchQueries({ queryKey: WORKOUT_KEYS.detail(workout.id) }));
    await waitFor(() => expect(queryClient.getQueryState(WORKOUT_KEYS.detail(workout.id))?.status).toBe("error"));
    expect(nameField()).toHaveValue("Mine");
    expect(rowNames()).toHaveLength(3);
  });

  it("a catalog synced earlier in the visit is not used: the page asks again and waits", async () => {
    const { workout } = start();
    const { router } = renderApp("/app/exercises");
    await screen.findAllByText("Bench Press");
    // Since that sync the exercise was edited on another device (a new copy); now the lifter opens Save as routine.
    const held = deferred<void>();
    const copy = makeExercise({ id: exerciseId(30), name: "Bench (edited)", forkedFromExerciseId: exerciseId(1), createdAt: "2026-05-01T00:00:00.000Z" });
    server.use(
      http.get(`${API_BASE_URL}/v1/exercises`, async () => {
        await held.promise;
        return HttpResponse.json({ exercises: [copy], syncToken: "1.200" });
      }),
    );
    await act(() => router.navigate(routineFromWorkoutPath(workout.id)));
    expect(await screen.findByText("Loading your workout…")).toBeInTheDocument();
    // A real wait, not `quiet()`: the sync is held open here.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(editorShown()).toBe(false);
    held.resolve();
    await editor();
    expect(rowNames()).toEqual(["Overhead Press", "Bench (edited)", "Barbell Row"]);
  });
});

describe("10.9 §5 — the workout can't be read", () => {
  it("a failed read says so in the workout's words, and Try again opens the editor", async () => {
    const { workout, fake } = start();
    fake.failNext({ method: "GET", path: /^\/v1\/workouts\/[^/]+$/ }, () => problemResponse(500, "internal"));
    const { user } = open(workout.id);
    expect(await screen.findByRole("alert")).toHaveTextContent(WORKOUT_LOAD_FAILED);
    expect(editorShown()).toBe(false);
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await editor();
    expect(nameField()).toHaveValue("Leg day");
  });

  it("offline with nothing read yet says so instead of loading forever", async () => {
    const { workout } = start();
    const { router } = renderApp("/app/exercises");
    await screen.findAllByText("Bench Press");
    onlineManager.setOnline(false);
    await act(() => router.navigate(routineFromWorkoutPath(workout.id)));
    expect(await screen.findByRole("alert")).toHaveTextContent(WORKOUT_LOAD_FAILED);
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
    expect(screen.queryByText("Loading your workout…")).toBeNull();
  });
});

/** Minor 841: the only key opening and saving the editor writes, pinned from a run on 2026-12-10 (the catalog's cache). */
const EXPECTED_KEYS = [catalogKey(USER_ID)];

describe("10.9 AC9 — nothing about the workout is kept in browser storage", () => {
  it("opening the editor writes no storage key for it", async () => {
    const { workout } = start();
    const local = vi.spyOn(Storage.prototype, "setItem");
    const { user, router } = open(workout.id);
    await editor();
    // minor 1307: watched through Save until the routine's page, not only until the editor shows.
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/app\/workouts\/routines\/[0-9a-f-]{36}$/));
    // minor 841: every key is pinned, and no value holds the workout's id under any key.
    const calls = local.mock.calls.map(([key, value]) => [key, value] as const);
    local.mockRestore();
    expect([...new Set(calls.map(([key]) => key))].sort()).toEqual(EXPECTED_KEYS);
    expect(calls.some(([, value]) => value.includes(workout.id))).toBe(false);
  });
});

describe("10.9 §5 — a workout that can't be saved as a routine", () => {
  it("an unknown workout shows Not found", async () => {
    start();
    open("10000000-0000-4000-8000-00000000dead");
    expect(await screen.findByRole("heading", { level: 1, name: "Page not found" })).toBeInTheDocument();
  });

  it("a workout still in progress shows Not found", async () => {
    const live = makeWorkoutDetail({ exercises: [{ modality: "weight_reps", name: "Bench Press", exerciseId: exerciseId(1) }] });
    const fake = createWorkoutFake({ active: live, catalog: [...catalog] });
    prepareApp({ auth, fake, catalog: [...catalog] });
    open(live.id);
    expect(await screen.findByRole("heading", { level: 1, name: "Page not found" })).toBeInTheDocument();
  });
});

describe("10.9 §5, minor 842 (#417) — a section done in two parts", () => {
  it("minor 842: the exercises are together and the line names the section", async () => {
    const workout = finished({
      exercises: [
        { modality: "weight_reps", name: "Bench Press", exerciseId: exerciseId(1), sectionIndex: 0, sets: [makeSet({ setNumber: 1 })] },
        { modality: "weight_reps", name: "Overhead Press", exerciseId: exerciseId(3), sets: [makeSet({ setNumber: 1 })] },
        { modality: "weight_reps", name: "Barbell Row", exerciseId: exerciseId(2), sectionIndex: 0, sets: [makeSet({ setNumber: 1 })] },
      ],
    });
    start({ workout });
    open(workout.id);
    await editor();
    expect(rowNames()).toEqual(["Bench Press", "Barbell Row", "Overhead Press"]);
    expect(alerts()).toEqual([sectionJoined(["Strength"])]);
  });
});

describe("10.9 AC5, minor 840 — sets cut names the newest copy", () => {
  it("minor 840: an edited exercise with 22 sets is named as its row shows it", async () => {
    const rows = [...catalog, makeExercise({ id: exerciseId(20), name: "Bench (mine)", forkedFromExerciseId: exerciseId(1), createdAt: "2026-03-01T00:00:00.000Z" })];
    const workout = finished({
      exercises: [{ modality: "weight_reps", name: "Bench Press", exerciseId: exerciseId(1), sets: Array.from({ length: 22 }, (_, i) => makeSet({ setNumber: i + 1 })) }],
    });
    start({ workout, rows });
    open(workout.id);
    await editor();
    expect(rowNames()).toEqual(["Bench (mine)"]);
    expect(alerts()).toEqual([importNoticeText({ code: "sets-cut", names: ["Bench (mine)"] })]);
  });
});

describe("10.9 AC7, minor 838 — a name cut to fit (2) says so", () => {
  it("minor 838: a taken 78-character title", async () => {
    const workout = finished({ title: "L".repeat(78) });
    start({ workout, routines: [makeRoutine({ id: routineId(1), name: "L".repeat(78) })] });
    open(workout.id);
    await editor();
    expect(nameField()).toHaveValue(`${"L".repeat(76)} (2)`);
    expect(alerts()).toEqual([importNoticeText({ code: "name-cut" })]);
  });

  it("Review Focus 3: a taken 90-character title shows one name-cut line", async () => {
    const workout = finished({ title: "T".repeat(90) });
    start({ workout, routines: [makeRoutine({ id: routineId(1), name: "T".repeat(80) })] });
    open(workout.id);
    await editor();
    expect(alerts()).toEqual([importNoticeText({ code: "name-cut" })]);
  });

  it("minor 838: a taken 76-character title gets (2) with no line", async () => {
    const workout = finished({ title: "L".repeat(76) });
    start({ workout, routines: [makeRoutine({ id: routineId(1), name: "L".repeat(76) })] });
    open(workout.id);
    await editor();
    expect(nameField()).toHaveValue(`${"L".repeat(76)} (2)`);
    expect(alerts()).toEqual([]);
  });
});

describe("10.9 AC5, minor 1167 — an empty section over 8 is named as empty", () => {
  it("minor 1167: a ninth, empty section", async () => {
    const ids = [exerciseId(1), exerciseId(2), exerciseId(3)];
    const names = ["Bench Press", "Barbell Row", "Overhead Press"];
    const workout = finished({
      sections: Array.from({ length: 9 }, (_, i) => ({ name: `S${i}`, notes: null })),
      exercises: Array.from({ length: 8 }, (_, i) => ({
        modality: "weight_reps" as const,
        name: names[i % 3]!,
        exerciseId: ids[i % 3]!,
        sectionIndex: i,
        sets: [makeSet({ setNumber: 1 })],
      })),
    });
    start({ workout });
    open(workout.id);
    await editor();
    expect(alerts()).toContain("Only the first 8 sections were kept. Left out, with no exercises: S8.");
  });

  it("minor 1309: one empty and one used section over 8 are named in their own lists", async () => {
    const ids = [exerciseId(1), exerciseId(2), exerciseId(3)];
    const names = ["Bench Press", "Barbell Row", "Overhead Press"];
    const used = [0, 1, 2, 4, 5, 6, 7, 8, 9];
    const workout = finished({
      sections: Array.from({ length: 10 }, (_, i) => ({ name: `S${i}`, notes: null })),
      exercises: used.map((section, i) => ({
        modality: "weight_reps" as const,
        name: names[i % 3]!,
        exerciseId: ids[i % 3]!,
        sectionIndex: section,
        sets: [makeSet({ setNumber: 1 })],
      })),
    });
    start({ workout });
    open(workout.id);
    await editor();
    expect(alerts()).toContain("Only the first 8 sections were kept. Left out, with their exercises: S9. Left out, with no exercises: S3.");
  });
});
