import { waitFor, within } from "@testing-library/react";
import { http } from "msw";
import { afterEach, describe, expect, it } from "vitest";

import { auth } from "../../test/authStub";
import { API_BASE_URL } from "../../test/env";
import { server } from "../../test/msw/server";
import { quiet } from "../../test/quiet";
import { renderTwoTabs, type TestTab } from "../../test/twoTabs";
import { makeSet, makeWorkoutDetail } from "../../test/workoutFixtures";
import { createWorkoutFake } from "../../test/workoutFake";
import { cleanupApp, deferred, prepareApp } from "../../test/workoutHarness";
import { setPosts, activeReads } from "../../test/sessionHelpers";

afterEach(() => {
  cleanupApp();
});

const card = (tab: TestTab) => within(tab.view.getByRole("article", { name: "X" }));
const logIn = (tab: TestTab) => within(tab.view.getByTestId("session-bar")).getByRole("button", { name: /^Log .* for X$/ });

async function twoTabsOnOneWorkout() {
  const active = makeWorkoutDetail({ exercises: [{ modality: "weight_reps", name: "X", sets: [makeSet({ setNumber: 1, weight: 60, reps: 8 })] }] });
  const fake = createWorkoutFake({ active });
  prepareApp({ auth, fake });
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
