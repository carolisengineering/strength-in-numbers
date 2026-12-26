import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { http } from "msw";
import { afterEach, describe, expect, it } from "vitest";

import type { WorkoutDetail } from "@sin/core";

import { localStorageAdapter } from "../../storage/storage";
import { auth } from "../../test/authStub";
import { exerciseId, makeExercise } from "../../test/catalogFixtures";
import { observability } from "../../test/observabilityStub";
import { stubOnline } from "../../test/onlineStub";
import { API_BASE_URL } from "../../test/env";
import { server } from "../../test/msw/server";
import { quiet } from "../../test/quiet";
import { renderTwoTabs, type TestTab } from "../../test/twoTabs";
import { makeSet, makeWorkoutDetail } from "../../test/workoutFixtures";
import { createWorkoutFake, type WorkoutFake } from "../../test/workoutFake";
import { cleanupApp, deferred, prepareApp } from "../../test/workoutHarness";
import { setPosts, activeReads } from "../../test/sessionHelpers";
import { waitingTitle } from "./outbox/finishMessages";
import { __resetFinishListeners, onWorkoutFinished } from "./finishEvents";
import { WORKOUT_KEYS } from "./queries";
import { GONE_NOTICE } from "./WorkoutsScreen";

afterEach(() => {
  // Unmount both trees before the env is unstubbed: a late render would read an empty config.
  cleanup();
  __resetFinishListeners();
  cleanupApp();
});
const online = stubOnline();

const card = (tab: TestTab) => within(tab.view.getByRole("article", { name: "X" }));
const logIn = (tab: TestTab) => within(tab.view.getByTestId("session-bar")).getByRole("button", { name: /^Log .* for X$/ });

const bench = makeExercise({ id: exerciseId(1), name: "Bench Press" });

async function twoTabsOnOneWorkout(exercises: string[] = ["X"]) {
  const active = makeWorkoutDetail({
    exercises: exercises.map((name, i) => ({ modality: "weight_reps" as const, name, sets: i === 0 ? [makeSet({ setNumber: 1, weight: 60, reps: 8 })] : [] })),
  });
  const fake = createWorkoutFake({ active, catalog: [bench] });
  prepareApp({ auth, fake, catalog: [bench] });
  const tabs = renderTwoTabs("/app/workouts");
  await tabs.A.view.findByRole("heading", { name: "Workout" });
  await tabs.B.view.findByRole("heading", { name: "Workout" });
  return { fake, ...tabs };
}

describe("06.6 AC21 — a set logged in one tab shows in the other", () => {
  it("B's card shows A's set as not saved yet, then saved, and B never reloads", async () => {
    const t = await twoTabsOnOneWorkout();
    const gate = deferred<void>();
    // Hold the create until the test lets it through; the fake answers it then.
    server.use(http.post(`${API_BASE_URL}/v1/workout-exercises/:id/sets`, async () => void (await gate.promise)));
    const readsBefore = activeReads(t.fake);

    const reps = card(t.A).getByLabelText("Reps");
    await t.A.user.clear(reps);
    await t.A.user.type(reps, "5");
    await t.A.user.click(logIn(t.A));

    await waitFor(() => expect(card(t.B).getByRole("button", { name: /× 5/ })).toHaveTextContent("Not saved yet"));
    gate.resolve();
    await waitFor(() => expect(card(t.B).getByRole("button", { name: /× 5/ })).not.toHaveTextContent("Not saved yet"));
    await quiet({ queryClient: t.B.queryClient });
    expect(card(t.B).getAllByRole("button", { name: /× 5/ })).toHaveLength(1);
    expect(card(t.A).getAllByRole("button", { name: /× 5/ })).toHaveLength(1);
    expect(setPosts(t.fake)).toHaveLength(1);
    // B was told: it drew the server's row without reading `/active` again.
    expect(activeReads(t.fake)).toBe(readsBefore);
  });
});

// ---- Task 4: what moves the other tab on --------------------------------------------------------

/** Each card's exercise name, in order (a collapsed card's heading holds its summary after " · "). */
const cardNamesIn = (tab: TestTab) =>
  tab.view
    .queryAllByRole("article")
    .map((a) => (a.getAttribute("aria-label") ?? within(a).getByRole("heading", { level: 2 }).textContent ?? "").split(/,| · /)[0]!.trim());
const startHeading = (tab: TestTab) => tab.view.queryByRole("heading", { name: "Start a workout" });
const finishDialog = () => within(screen.getByRole("dialog", { name: "Finish workout?" }));

async function finishIn(tab: TestTab) {
  await tab.user.click(tab.view.getByRole("button", { name: "Finish workout" }));
  await tab.user.click(finishDialog().getByRole("button", { name: "Finish" }));
}
function goOffline(fake: WorkoutFake) {
  online.set(false);
  fake.setOffline(true);
  window.dispatchEvent(new Event("offline"));
}
function goOnline(fake: WorkoutFake) {
  online.set(true);
  fake.setOffline(false);
  window.dispatchEvent(new Event("online"));
}

describe("06.6 AC19 — a finish in one tab moves the other on", () => {
  it("A's queued finish shows B the waiting card; once it lands, B shows Start, and the finish ran once, in A", async () => {
    const t = await twoTabsOnOneWorkout();
    const emitted: string[] = [];
    onWorkoutFinished((e) => emitted.push(e.workoutId));
    const id = t.fake.state.active!.id;
    // B's typed draft, stored: the landing clears it.
    const reps = card(t.B).getByLabelText("Reps");
    await t.B.user.clear(reps);
    await t.B.user.type(reps, "12");
    goOffline(t.fake);
    await finishIn(t.A);

    expect(await t.B.view.findByRole("heading", { name: waitingTitle(1) })).toBeInTheDocument();
    expect(t.B.view.queryByRole("heading", { name: "Workout" })).toBeNull();

    goOnline(t.fake);
    await waitFor(() => expect(startHeading(t.B)).not.toBeNull());
    await quiet({ queryClient: t.B.queryClient });
    expect(t.B.queryClient.getQueryData<WorkoutDetail>(WORKOUT_KEYS.detail(id))?.endedAt).toEqual(expect.any(String));
    expect(localStorageAdapter().get("sin:workout:drafts") ?? "").not.toContain(id);
    expect(observability.track.mock.calls.filter((c) => c[0] === "workout_finished")).toHaveLength(1);
    expect(emitted).toEqual([id]);
  });

  it("minor 632: two Finish taps at once, one per tab: the tab that doesn't send keeps its session up until its own tap lands", async () => {
    const t = await twoTabsOnOneWorkout();
    const id = t.fake.state.active!.id;
    const gate = deferred<void>();
    // Hold the finish so both taps are seen waiting; the fake answers it once the gate opens (and only then records it).
    let finishes = 0;
    server.use(
      http.patch(`${API_BASE_URL}/v1/workouts/:id`, async () => {
        finishes += 1;
        await gate.promise;
      }),
    );
    const wentNull = { A: false, B: false };
    for (const tab of [t.A, t.B]) {
      tab.queryClient.getQueryCache().subscribe(() => {
        if (tab.queryClient.getQueryData(WORKOUT_KEYS.active) === null && tab.router.state.location.pathname === "/app/workouts") wentNull[tab.label as "A" | "B"] = true;
      });
    }
    await t.A.user.click(t.A.view.getByRole("button", { name: "Finish workout" }));
    const dialogA = screen.getByRole("dialog", { name: "Finish workout?" });
    await t.B.user.click(t.B.view.getByRole("button", { name: "Finish workout" }));
    const dialogs = screen.getAllByRole("dialog", { name: "Finish workout?" });
    const dialogB = dialogs.find((d) => d !== dialogA)!;
    // Both confirms in one task, before either tab has stored its finish.
    fireEvent.click(within(dialogA).getByRole("button", { name: "Finish" }));
    fireEvent.click(within(dialogB).getByRole("button", { name: "Finish" }));

    await waitFor(() => expect(finishes).toBe(1));
    expect(t.A.view.getByRole("heading", { name: "Workout" })).toBeInTheDocument();
    expect(t.B.view.getByRole("heading", { name: "Workout" })).toBeInTheDocument();
    gate.resolve();
    await waitFor(() => expect(t.A.router.state.location.pathname).toBe(`/app/workouts/${id}`));
    await waitFor(() => expect(t.B.router.state.location.pathname).toBe(`/app/workouts/${id}`));
    expect(wentNull).toEqual({ A: false, B: false });
    expect(finishes).toBe(1);
    expect(observability.track.mock.calls.filter((c) => c[0] === "workout_finished")).toHaveLength(1);
  });
});

describe("06.6 AC20 — starting, discarding or reshaping the workout reaches the other tab", () => {
  it("A discards: B shows the Workouts screen with the gone notice", async () => {
    const t = await twoTabsOnOneWorkout();
    const menu = t.A.view.getByRole("button", { name: "Workout menu" });
    await t.A.user.click(menu);
    await t.A.user.click(t.A.view.getByRole("button", { name: "Discard workout" }));
    await t.A.user.click(within(screen.getByRole("dialog", { name: "Discard this workout?" })).getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(startHeading(t.A)).not.toBeNull());
    await waitFor(() => expect(startHeading(t.B)).not.toBeNull());
    expect(await t.B.view.findByText(GONE_NOTICE)).toBeInTheDocument();
    // Deferred minor: a discard elsewhere is not a conflict; neither tab tracks one.
    await quiet();
    expect(observability.track.mock.calls.filter((c) => c[0] === "workout_conflict")).toEqual([]);
  });

  it("A starts a workout: B opens its session", async () => {
    const fake = createWorkoutFake({ active: null });
    prepareApp({ auth, fake });
    const t = renderTwoTabs("/app/workouts");
    await t.A.view.findByRole("heading", { name: "Start a workout" });
    await t.B.view.findByRole("heading", { name: "Start a workout" });
    await t.A.user.click(t.A.view.getByRole("button", { name: "Start empty workout" }));
    await t.A.view.findByRole("heading", { name: "Workout" });
    expect(await t.B.view.findByRole("heading", { name: "Workout" })).toBeInTheDocument();
  });

  it("A adds an exercise: B's cards redraw from the re-read", async () => {
    const t = await twoTabsOnOneWorkout();
    await t.A.user.click(t.A.view.getAllByRole("button", { name: "Add exercise" }).at(-1)!);
    const dialog = await screen.findByRole("dialog", { name: "Add exercise" });
    await t.A.user.click(within(within(dialog).getByRole("region", { name: "All exercises" })).getByRole("button", { name: /Bench Press/ }));
    await waitFor(() => expect(cardNamesIn(t.A)).toEqual(["X", "Bench Press"]));
    await waitFor(() => expect(cardNamesIn(t.B)).toEqual(["X", "Bench Press"]));
  });

  it("A removes an exercise: B's card goes", async () => {
    const t = await twoTabsOnOneWorkout(["X", "Row"]);
    const collapsed = within(within(t.A.view.getByRole("article", { name: /^Row/ })).getByRole("heading", { level: 2 })).queryByRole("button");
    if (collapsed !== null) await t.A.user.click(collapsed);
    await t.A.user.click(within(t.A.view.getByRole("article", { name: /^Row/ })).getByRole("button", { name: /^Options for / }));
    await t.A.user.click(within(t.A.view.getByRole("article", { name: /^Row/ })).getByRole("button", { name: "Remove exercise" }));
    // Row has no sets, so it may go without asking.
    const confirm = screen.queryByRole("dialog", { name: "Remove Row?" });
    if (confirm !== null) await t.A.user.click(within(confirm).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(cardNamesIn(t.A).some((n) => n.startsWith("Row"))).toBe(false));
    await waitFor(() => expect(cardNamesIn(t.B).some((n) => n.startsWith("Row"))).toBe(false));
  });

  it("A regroups (Move down): B's cards take the new order", async () => {
    const t = await twoTabsOnOneWorkout(["X", "Row"]);
    await t.A.user.click(within(t.A.view.getByRole("article", { name: /^X/ })).getByRole("button", { name: /^Options for / }));
    await t.A.user.click(within(t.A.view.getByRole("article", { name: /^X/ })).getByRole("button", { name: "Move down" }));
    await waitFor(() => expect(t.fake.state.active!.exercises.map((e) => e.exerciseNameSnapshot)).toEqual(["Row", "X"]));
    await waitFor(() => expect(cardNamesIn(t.B)).toEqual(["Row", "X"]));
  });
});
