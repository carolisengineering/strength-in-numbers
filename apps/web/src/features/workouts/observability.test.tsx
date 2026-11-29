import { MODALITY_VALUES, SET_TYPE_VALUES } from "@sin/core";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { HttpResponse } from "msw";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({
  state: {
    isLoading: false,
    isAuthenticated: true,
    error: undefined as Error | undefined,
    loginWithRedirect: vi.fn(),
    logout: vi.fn(),
    getAccessTokenSilently: vi.fn(),
  },
}));
vi.mock("@auth0/auth0-react", () => ({ useAuth0: () => auth.state }));

const observability = vi.hoisted(() => ({ track: vi.fn(), reportError: vi.fn() }));
vi.mock("../../observability/track", () => ({ track: observability.track }));
vi.mock("../../observability/reportError", () => ({ reportError: observability.reportError }));

import { exerciseId, makeExercise } from "../../test/catalogFixtures";
import { makeSet, makeWorkoutDetail, type ExerciseSpec } from "../../test/workoutFixtures";
import { createWorkoutFake, problemResponse } from "../../test/workoutFake";
import { cleanupApp, prepareApp, renderApp } from "../../test/workoutHarness";
import { card as cardOf, deleteSetIn, discardWorkout, finishButton, logButton, makeCurrent, optionsButton, restBetweenSets } from "../../test/sessionHelpers";

// Distinctive on purpose, so a leak is unmistakable in a scan.
const SECRET_NAME = "Zebra Overhead Press";
const SECRET_NUMBERS = ["73.5", "11"]; // the weight and reps typed below
const bench = makeExercise({ id: exerciseId(1), name: SECRET_NAME, modality: "weight_reps" });

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
type Kind = "string" | "number" | "boolean";
/** Spec 06.1 §9, plus the 06.0 picker's own event: the only events and properties that may appear. */
const SHAPES: Record<string, Record<string, Kind>> = {
  workout_started: { resumed: "boolean", fromRoutine: "boolean" },
  exercise_added: { modality: "string" },
  exercise_moved: { direction: "string" },
  exercise_removed: { setCount: "number" },
  set_logged: { modality: "string", setType: "string", edited: "boolean", msToLog: "number" },
  set_edited: { modality: "string" },
  set_deleted: { modality: "string", viaUndo: "boolean" },
  finish_blocked: { incompleteCount: "number" },
  // Spec 17.1 AC53: endedEarly and unloggedPlannedSets are scalars.
  // Spec 06.7 §9: `queued`, and `waitedMs` only when queued; three new finish events.
  workout_finished: { exerciseCount: "number", setCount: "number", durationMin: "number", viaReplay: "boolean", endedEarly: "boolean", unloggedPlannedSets: "number", hadPlannedDuration: "boolean", queued: "boolean", waitedMs: "number" },
  workout_finish_queued: { reason: "string" },
  workout_finish_failed: { status: "number" },
  workout_finish_elsewhere: {},
  workout_discarded: { phase: "string", setCount: "number" },
  workout_conflict: { kind: "string" },
  exercise_picked: { source: "string", msSinceOpen: "number" },
  // Spec 06.2 AC18: the outbox reports a status code and a duration only.
  set_sync_failed: { status: "number" },
  set_sync_delayed: { ms: "number" },
  // Spec 18.0 AC43: Change Time.
  workout_retimed: { where: "string", changed: "string", daysBack: "number" },
};
const ENUMS: Record<string, readonly string[]> = {
  modality: MODALITY_VALUES,
  setType: SET_TYPE_VALUES,
  direction: ["up", "down"],
  phase: ["active", "finished", "unsent"],
  reason: ["offline", "slow"],
  kind: ["gone", "finished", "retired", "unavailable", "stale-position", "clock", "stale-target", "unchecked"],
  where: ["live", "edit"],
  changed: ["start", "duration", "both"],
};
const OPERATIONS = [
  "add-exercise", "move-exercise", "remove-exercise", "create-set", "update-set", "delete-set", "finish", "discard", "start-workout", "load-active", "load-workout", "change-time",
];

const seen = new Set<string>();

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  // Every flow's payloads are scanned after the test that drove it.
  for (const [event, props] of observability.track.mock.calls as [string, Record<string, unknown> | undefined][]) {
    seen.add(event);
    const shape = SHAPES[event];
    expect(shape, `unexpected event ${event}`).toBeDefined();
    for (const [key, value] of Object.entries(props ?? {})) {
      expect(Object.keys(shape!), `${event} has an unexpected property ${key}`).toContain(key);
      expect(typeof value, `${event}.${key}`).toBe(shape![key]);
      if (typeof value === "string") {
        expect(value).not.toMatch(UUID);
        expect(value).not.toContain(SECRET_NAME);
        for (const n of SECRET_NUMBERS) expect(value).not.toBe(n);
        if (ENUMS[key]) expect(ENUMS[key], `${event}.${key}=${value}`).toContain(value);
      }
    }
  }
  for (const call of observability.reportError.mock.calls) {
    const context = call[1] as Record<string, unknown>;
    expect(Object.keys(context).sort()).toEqual(["op", "source"]);
    expect(context["source"]).toBe("workouts");
    expect(OPERATIONS).toContain(context["op"]);
  }
  observability.track.mockReset();
  observability.reportError.mockReset();
  cleanupApp();
});

afterAll(() => {
  // Across the flows below, every event in §9 has actually fired.
  // `set_sync_delayed` needs a > 2 s sync: covered on fake timers in outbox.drain.test.ts.
  const elsewhere = new Set(["exercise_picked", "set_sync_delayed"]);
  for (const event of Object.keys(SHAPES).filter((e) => !elsewhere.has(e))) expect(seen, event).toContain(event);
});

async function setup(exercises: ExerciseSpec[] = []) {
  const fake = createWorkoutFake({ active: makeWorkoutDetail({ exercises }), catalog: [bench] });
  prepareApp({ auth, fake, catalog: [bench] });
  const app = renderApp("/app/workouts");
  await screen.findByRole("heading", { name: "Workout" });
  return { fake, ...app };
}

const card = (name: string) => within(cardOf(name));
const finishConfirm = () => within(screen.getByRole("dialog", { name: "Finish workout?" })).getByRole("button", { name: "Finish" });

describe("AC35 — observability hygiene across the flows", () => {
  it("start (fresh and resumed)", async () => {
    const fake = createWorkoutFake();
    prepareApp({ auth, fake });
    const { user } = renderApp("/app/workouts");
    await user.click(await screen.findByRole("button", { name: "Start empty workout" }));
    await screen.findByRole("heading", { name: "Workout" });
    expect(observability.track).toHaveBeenCalledWith("workout_started", { resumed: false, fromRoutine: false });
  });

  it("start when one is already in progress", async () => {
    const fake = createWorkoutFake();
    prepareApp({ auth, fake });
    const { user } = renderApp("/app/workouts");
    const start = await screen.findByRole("button", { name: "Start empty workout" });
    fake.state.active = makeWorkoutDetail();
    await user.click(start);
    await screen.findByRole("heading", { name: "Workout" });
    expect(observability.track).toHaveBeenCalledWith("workout_started", { resumed: true, fromRoutine: false });
  });

  it("add, log, edit, delete a set, move, remove, finish", async () => {
    const { user, router } = await setup();
    await user.click(screen.getByRole("button", { name: "Add exercise" }));
    const dialog = await screen.findByRole("dialog", { name: "Add exercise" });
    await user.click(within(within(dialog).getByRole("region", { name: "All exercises" })).getByRole("button", { name: new RegExp(SECRET_NAME) }));
    await screen.findByRole("article", { name: SECRET_NAME });

    await user.type(card(SECRET_NAME).getByLabelText("Weight"), SECRET_NUMBERS[0]!);
    await user.type(card(SECRET_NAME).getByLabelText("Reps"), SECRET_NUMBERS[1]!);
    await user.click(logButton(SECRET_NAME));
    await card(SECRET_NAME).findByText(/73\.5 kg × 11/);

    await user.click(card(SECRET_NAME).getByRole("button", { name: /73\.5 kg × 11/ }));
    const sheet = screen.getByRole("dialog", { name: new RegExp(`Set 1 · ${SECRET_NAME}`) });
    await user.clear(within(sheet).getByLabelText("Reps"));
    await user.type(within(sheet).getByLabelText("Reps"), "9");
    await user.click(within(sheet).getByRole("button", { name: "Save" }));
    await card(SECRET_NAME).findByText(/73\.5 kg × 9/);

    await user.click(card(SECRET_NAME).getByRole("button", { name: /73\.5 kg × 9/ }));
    await deleteSetIn(user, screen.getByRole("dialog", { name: /^Set 1/ }));
    await waitFor(() => expect(card(SECRET_NAME).queryByText(/73\.5/)).not.toBeInTheDocument());

    await user.click(optionsButton(SECRET_NAME));
    await user.click(card(SECRET_NAME).getByRole("button", { name: "Remove exercise" }));
    await waitFor(() => expect(screen.queryByRole("article", { name: SECRET_NAME })).not.toBeInTheDocument());
    expect(observability.track).toHaveBeenCalledWith("exercise_removed", { setCount: 0 });

    // finish needs a set: add the exercise again and log one
    await user.click(screen.getByRole("button", { name: "Add exercise" }));
    const again = await screen.findByRole("dialog", { name: "Add exercise" });
    await user.click(within(within(again).getByRole("region", { name: "All exercises" })).getByRole("button", { name: new RegExp(SECRET_NAME) }));
    await screen.findByRole("article", { name: SECRET_NAME });
    await user.type(card(SECRET_NAME).getByLabelText("Weight"), SECRET_NUMBERS[0]!);
    await user.type(card(SECRET_NAME).getByLabelText("Reps"), SECRET_NUMBERS[1]!);
    await restBetweenSets(); // Spec 17.1: the bar's double-tap window spans a panel swap
    await user.click(logButton(SECRET_NAME));
    await card(SECRET_NAME).findByText(/73\.5 kg × 11/);
    await user.click(finishButton());
    await user.click(finishConfirm());
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/app\/workouts\/.+/));
    expect(observability.track).toHaveBeenCalledWith("workout_finished", expect.objectContaining({ exerciseCount: 1, setCount: 1 }));
  });

  it("move", async () => {
    const { user } = await setup([
      { modality: "weight_reps", name: "A" },
      { modality: "weight_reps", name: "B" },
    ]);
    await makeCurrent(user, "B"); // Spec 17.1 AC9: only the current card has Options
    await user.click(optionsButton("B"));
    await user.click(card("B").getByRole("button", { name: "Move up" }));
    await waitFor(() => expect(observability.track).toHaveBeenCalledWith("exercise_moved", { direction: "up" }));
  });

  it("finish blocked, then finished by replay", async () => {
    const { fake, user, router } = await setup([
      { modality: "weight_reps", name: "X", sets: [makeSet({ setNumber: 1, weight: null, weightUnit: null, reps: 8, isComplete: false })] },
    ]);
    await user.click(finishButton());
    await user.click(finishConfirm());
    await screen.findByText("Needs data");
    expect(observability.track).toHaveBeenCalledWith("finish_blocked", { incompleteCount: 1 });

    // fix it, then have the first finish "land" with a lost response
    await user.click(screen.getByRole("button", { name: /Needs data/ }));
    await user.type(within(screen.getByRole("dialog", { name: /Set 1/ })).getByLabelText("Weight"), "60");
    await user.click(within(screen.getByRole("dialog", { name: /Set 1/ })).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByText("Needs data")).not.toBeInTheDocument());
    const id = fake.state.active!.id;
    // Spec 06.7 AC3: the finish lands, its reply is lost, the outbox replays it and reconciles the 409 as ours.
    fake.loseNextResponse({ method: "PATCH", path: /^\/v1\/workouts\/[^/]+$/ });
    await user.click(finishButton());
    await user.click(finishConfirm());
    await waitFor(() => expect(router.state.location.pathname).toBe(`/app/workouts/${id}`), { timeout: 4000 });
    expect(observability.track).toHaveBeenCalledWith("workout_finished", expect.objectContaining({ viaReplay: true }));
  });

  it("06.7 §9 — a finish with no signal is queued (workout_finish_queued)", async () => {
    const onLine = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    try {
      const { fake, user, router } = await setup([{ modality: "weight_reps", name: "X", sets: [makeSet({ setNumber: 1 })] }]);
      fake.setOffline(true);
      window.dispatchEvent(new Event("offline"));
      const id = fake.state.active!.id;
      await user.click(finishButton());
      await user.click(finishConfirm());
      await waitFor(() => expect(router.state.location.pathname).toBe(`/app/workouts/${id}`));
      expect(observability.track).toHaveBeenCalledWith("workout_finish_queued", { reason: "offline" });
      // Back online, let the finish land inside the test: a retry left pending would write the outbox after the cleanup.
      onLine.mockReturnValue(true);
      fake.setOffline(false);
      window.dispatchEvent(new Event("online"));
      await waitFor(() => expect(observability.track).toHaveBeenCalledWith("workout_finished", expect.objectContaining({ queued: true })));
    } finally {
      onLine.mockRestore();
    }
  });

  it("06.7 §9 — a refused finish (workout_finish_failed) and one finished elsewhere (workout_finish_elsewhere)", async () => {
    const { fake, user, router } = await setup([{ modality: "weight_reps", name: "X", sets: [makeSet({ setNumber: 1 })] }]);
    fake.failNext({ method: "PATCH", path: /\/v1\/workouts\// }, () => problemResponse(422, "validation-error"));
    await user.click(finishButton());
    await user.click(finishConfirm());
    await waitFor(() => expect(observability.track).toHaveBeenCalledWith("workout_finish_failed", { status: 422 }));
    // Finished on another device meanwhile: the next Finish replaces the refused op and reconciles the 409.
    const id = fake.state.active!.id;
    fake.failNext({ method: "PATCH", path: /\/v1\/workouts\// }, () => problemResponse(409, "workout-finished"));
    fake.state.finished.set(id, { ...fake.state.active!, endedAt: new Date(Date.now() - 60_000).toISOString() });
    fake.state.active = null;
    await user.click(finishButton());
    await user.click(finishConfirm());
    await waitFor(() => expect(router.state.location.pathname).toBe(`/app/workouts/${id}`));
    expect(observability.track).toHaveBeenCalledWith("workout_finish_elsewhere", {});
  });

  it("discard", async () => {
    const { user } = await setup([{ modality: "weight_reps", name: "X", sets: [makeSet({ setNumber: 1 })] }]);
    await discardWorkout(user);
    await user.click(within(screen.getByRole("dialog", { name: "Discard this workout?" })).getByRole("button", { name: "Discard" }));
    await screen.findByRole("heading", { name: "Start a workout" });
  });

  it("delete from the summary", async () => {
    const finished = makeWorkoutDetail({ endedAt: "2026-10-02T11:00:00.000Z", exercises: [{ modality: "weight_reps", name: "X", sets: [makeSet({ setNumber: 1 })] }] });
    const fake = createWorkoutFake({ finished: [finished] });
    prepareApp({ auth, fake });
    const { user } = renderApp(`/app/workouts/${finished.id}`);
    await user.click(await screen.findByRole("button", { name: "Workout menu" })); // #107: Delete lives in the menu
    await user.click(screen.getByRole("button", { name: "Delete workout" }));
    await user.click(within(screen.getByRole("dialog", { name: "Delete this workout?" })).getByRole("button", { name: "Delete" }));
    await screen.findByRole("heading", { name: "Start a workout" });
  });

  // The finish's clock refusal is a refused finish op since Spec 06.7 (its banner and event: ActiveSession.refused.test.tsx).
  it("conflicts: retired, gone", async () => {
    const { fake, user } = await setup([{ modality: "weight_reps", name: "X", sets: [makeSet({ setNumber: 1 })] }]);
    // retired
    fake.failNext({ method: "POST", path: /\/exercises$/ }, () => problemResponse(409, "exercise-retired"));
    await user.click(screen.getByRole("button", { name: "Add exercise" }));
    const dialog = await screen.findByRole("dialog", { name: "Add exercise" });
    await user.click(within(within(dialog).getByRole("region", { name: "All exercises" })).getByRole("button", { name: new RegExp(SECRET_NAME) }));
    await screen.findByText(/has been retired/);
    // gone — through a structure write: queued set writes surface failures on the row instead (06.2)
    fake.failNext({ method: "DELETE", path: /\/workout-exercises\// }, () => problemResponse(409, "workout-finished"));
    fake.state.active = null;
    await user.click(optionsButton("X"));
    await user.click(card("X").getByRole("button", { name: "Remove exercise" }));
    await user.click(within(await screen.findByRole("dialog", { name: /^Remove X/ })).getByRole("button", { name: "Remove" }));
    await screen.findByRole("heading", { name: "Start a workout" });
    for (const kind of ["retired", "finished"]) {
      expect(observability.track).toHaveBeenCalledWith("workout_conflict", { kind });
    }
  });

  it("set_edited carries only the modality, and an unrecognised failure is reported with static tags only", async () => {
    const { fake, user } = await setup([{ modality: "weight_reps", name: "X", sets: [makeSet({ setNumber: 1, weight: 60, reps: 8 })] }]);
    fake.failNext({ method: "POST", path: /\/sets$/ }, () => problemResponse(409, "something-new"));
    await user.clear(card("X").getByLabelText("Reps"));
    await user.type(card("X").getByLabelText("Reps"), "7");
    await user.click(logButton("X"));

    await waitFor(() => expect(observability.reportError).toHaveBeenCalledTimes(1));
    expect(observability.reportError).toHaveBeenCalledWith(expect.anything(), { source: "workouts", op: "create-set" });
  });

  it("expected failures are not reported (06.2: retried by the outbox)", async () => {
    const { fake, user } = await setup([{ modality: "weight_reps", name: "X", sets: [makeSet({ setNumber: 1, weight: 60, reps: 8 })] }]);
    fake.failNext({ method: "POST", path: /\/sets$/ }, () => HttpResponse.error());
    await user.click(logButton("X"));
    fake.failNext({ method: "POST", path: /\/sets$/ }, () => problemResponse(500, "about:blank"));
    await user.click(await screen.findByRole("button", { name: "Retry now" }));
    await waitFor(() => expect(fake.requests.filter((r) => r.path.endsWith("/sets"))).toHaveLength(2));
    expect(observability.reportError).not.toHaveBeenCalled();
  });
});

describe("18.0 AC43 — the Change Time event in the hygiene scan", () => {
  it("a live Change Time emits workout_retimed with scalars only", async () => {
    const { user } = await setup();
    await user.click(screen.getByRole("button", { name: "Change time" }));
    const sheet = within(screen.getByRole("dialog", { name: "Change time" }));
    fireEvent.change(sheet.getByLabelText("Day"), { target: { value: "2000-06-01" } });
    await user.click(sheet.getByRole("button", { name: "Save time" }));
    await waitFor(() => expect(observability.track).toHaveBeenCalledWith("workout_retimed", expect.objectContaining({ where: "live", changed: "start" })));
  });
});

describe("the exercise-id helper used above is a real catalog id (sanity)", () => {
  it("is a UUID, so the scan's UUID rule would catch a leaked one", () => {
    expect(bench.id).toMatch(UUID);
  });
});
