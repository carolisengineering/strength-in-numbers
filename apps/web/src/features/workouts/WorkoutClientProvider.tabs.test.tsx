import { cleanup, waitFor, within } from "@testing-library/react";
import type { WorkoutDetail } from "@sin/core";
import { http } from "msw";
import { afterEach, describe, expect, it } from "vitest";

import { auth } from "../../test/authStub";
import { API_BASE_URL, USER_ID } from "../../test/env";
import { server } from "../../test/msw/server";
import { observability } from "../../test/observabilityStub";
import { quiet } from "../../test/quiet";
import { renderTwoTabs, type TestTab } from "../../test/twoTabs";
import { makeSet, makeWorkoutDetail } from "../../test/workoutFixtures";
import { createWorkoutFake, problemResponse } from "../../test/workoutFake";
import { cleanupApp, deferred, prepareApp } from "../../test/workoutHarness";
import { activeReads } from "../../test/sessionHelpers";
import { __resetFinishListeners, onWorkoutFinished } from "./finishEvents";
import { WORKOUT_KEYS } from "./queries";

afterEach(() => {
  // Unmount both trees before the env is unstubbed: a late render would read an empty config.
  cleanup();
  __resetFinishListeners();
  cleanupApp();
});

const card = (tab: TestTab) => within(tab.view.getByRole("article", { name: "X" }));
const logIn = (tab: TestTab) => within(tab.view.getByTestId("session-bar")).getByRole("button", { name: /^Log .* for X$/ });
const activeOf = (tab: TestTab) => tab.queryClient.getQueryData<WorkoutDetail | null>(WORKOUT_KEYS.active);
const setsOf = (tab: TestTab) => activeOf(tab)?.exercises[0]?.sets ?? [];

async function twoTabsOnOneWorkout() {
  const active = makeWorkoutDetail({ exercises: [{ modality: "weight_reps", name: "X", sets: [makeSet({ setNumber: 1, weight: 60, reps: 8 })] }] });
  const fake = createWorkoutFake({ active });
  prepareApp({ auth, fake });
  const tabs = renderTwoTabs("/app/workouts");
  await tabs.A.view.findByRole("heading", { name: "Workout" });
  await tabs.B.view.findByRole("heading", { name: "Workout" });
  await quiet({ queryClient: tabs.A.queryClient });
  await quiet({ queryClient: tabs.B.queryClient });
  return { fake, ...tabs };
}

async function logFive(tab: TestTab) {
  const reps = card(tab).getByLabelText("Reps");
  await tab.user.clear(reps);
  await tab.user.type(reps, "5");
  await tab.user.click(logIn(tab));
}

describe("06.6 AC18 — the other tab applies the sender's outcome to its caches only", () => {
  it("after A's create lands, B's cache has the server's row, and never went without the set in between", async () => {
    const t = await twoTabsOnOneWorkout();
    const gate = deferred<void>();
    server.use(http.post(`${API_BASE_URL}/v1/workout-exercises/:id/sets`, async () => void (await gate.promise)));
    await logFive(t.A);
    await waitFor(() => expect(setsOf(t.B)).toHaveLength(2));
    const counts: number[] = [];
    const unsubscribe = t.B.queryClient.getQueryCache().subscribe(() => counts.push(setsOf(t.B).length));
    const clientKey = setsOf(t.B)[1]!.id;
    gate.resolve();
    await waitFor(() => expect(t.fake.state.active!.exercises[0]!.sets).toHaveLength(2));
    const serverId = t.fake.state.active!.exercises[0]!.sets[1]!.id;
    await waitFor(() => expect(setsOf(t.B).map((s) => s.id)).toContain(serverId));
    unsubscribe();
    expect(setsOf(t.B).map((s) => s.id)).not.toContain(clientKey);
    expect(setsOf(t.B)).toHaveLength(2);
    expect(counts.every((n) => n === 2)).toBe(true);
  });

  it("a set the server refused is said once, by the sending tab, and B re-reads /active", async () => {
    const t = await twoTabsOnOneWorkout();
    t.fake.failNext({ method: "POST", path: /\/sets$/ }, () => problemResponse(422, "validation"));
    const readsBefore = activeReads(t.fake);
    await logFive(t.A);
    await waitFor(() => expect(card(t.B).getByRole("button", { name: /× 5/ })).toHaveTextContent(/Couldn.t save/));
    await waitFor(() => expect(activeReads(t.fake)).toBeGreaterThanOrEqual(readsBefore + 2));
    expect(observability.track.mock.calls.filter((c) => c[0] === "set_sync_failed")).toHaveLength(1);
  });

  it("Review focus 5: an outcome for a workout that isn't B's active one leaves B's /active alone", async () => {
    const t = await twoTabsOnOneWorkout();
    const before = activeOf(t.B);
    const readsBefore = activeReads(t.fake);
    // A third tab says a set of another workout landed.
    const other = "10000000-0000-4000-8000-0000000000ff";
    const key = "30000000-0000-4000-8000-0000000000ff";
    const C = t.bus.tab(t.locks.forTab("C"), "C");
    C.tabs.channel(`sin:workouts:${USER_ID}`).post({
      type: "synced",
      op: { id: "op-c", workoutId: other, workoutExerciseId: "we-c", userId: USER_ID, status: "sending", attempted: true, attempts: 1, nextAttemptAt: 0, enqueuedAt: 0, kind: "create", target: { clientGeneratedId: key }, body: { clientGeneratedId: key, reps: 3, isComplete: true } },
      row: makeSet({ clientGeneratedId: key }),
    });
    await quiet({ queryClient: t.B.queryClient });
    expect(activeOf(t.B)).toBe(before);
    expect(activeReads(t.fake)).toBe(readsBefore);
  });
});

describe("06.6 AC15 — the tab that taps Finish lands its own finish", () => {
  it("B, which doesn't send, taps Finish: it takes over sending, lands the finish once, and A emits nothing", async () => {
    const t = await twoTabsOnOneWorkout();
    expect(t.locks.holder(`sin:outbox-sender:${USER_ID}`)).toBe("A");
    const emitted: string[] = [];
    onWorkoutFinished((e) => emitted.push(e.workoutId));
    const id = t.fake.state.active!.id;
    await t.B.user.click(t.B.view.getByRole("button", { name: "Finish workout" }));
    await t.B.user.click(within(t.B.view.getByRole("dialog", { name: "Finish workout?" })).getByRole("button", { name: "Finish" }));
    await waitFor(() => expect(t.B.router.state.location.pathname).toBe(`/app/workouts/${id}`));
    const finished = observability.track.mock.calls.filter((c) => c[0] === "workout_finished");
    expect(finished).toHaveLength(1);
    expect(finished[0]![1]).toMatchObject({ queued: false });
    expect(emitted).toEqual([id]);
    await quiet({ queryClient: t.A.queryClient });
    expect(emitted).toEqual([id]);
  });
});
