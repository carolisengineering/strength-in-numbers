import { act, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The test setup mocks the hook for every file (Spec 13.2 AC27); here the real one runs in the real app.
vi.unmock("./useScreenShown");

import { auth } from "../test/authStub";
import { resetDesktop, setDesktop } from "../test/desktop";
import { observability } from "../test/observabilityStub";
import { holdGet } from "../test/screenShownHelpers";
import { createWorkoutFake } from "../test/workoutFake";
import { makeWorkoutDetail } from "../test/workoutFixtures";
import { cleanupApp, prepareApp, renderApp } from "../test/workoutHarness";
import { resetScreenClockForTests } from "./screenShown";

const shown = () =>
  observability.track.mock.calls.filter(([name]) => name === "screen_shown").map(([, props]) => (props as { screen: string }).screen);

/** Two animation frames: the one `markReady` asked for, and one more. */
const frames = () =>
  act(async () => {
    for (let i = 0; i < 2; i += 1) await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  });

beforeEach(() => resetScreenClockForTests());
afterEach(() => {
  resetDesktop();
  cleanupApp();
});

describe("13.2 AC24 — screen-shown timing in the app", () => {
  it("final review 3: a Start tap while the Workouts screen still loads records no active-session", async () => {
    const fake = createWorkoutFake({ active: null });
    prepareApp({ auth, fake });
    const { router } = renderApp("/app/history");
    expect(await screen.findByText("No finished workouts yet")).toBeInTheDocument();
    holdGet("/v1/routines");
    await act(() => router.navigate("/app/workouts"));
    await userEvent.click(await screen.findByRole("button", { name: "Start empty workout" }));
    expect(await screen.findByRole("heading", { name: "Workout" })).toBeInTheDocument();
    await frames();
    expect(shown()).toEqual([]);
  });

  it("final review 6 (Review focus 5): History at desktop width records once, from the detail pane", async () => {
    setDesktop(true);
    const workout = makeWorkoutDetail({
      startedAt: "2026-10-02T18:02:00.000Z",
      endedAt: "2026-10-02T19:00:00.000Z",
      exercises: [{ modality: "weight_reps", name: "Barbell bench press" }],
    });
    prepareApp({ auth, fake: createWorkoutFake({ finished: [workout], active: null }) });
    const { router } = renderApp("/app/profile");
    await screen.findByRole("heading", { name: "Profile" });
    await act(() => router.navigate("/app/history"));
    expect(await screen.findByRole("heading", { level: 1, name: /Workout|Oct/ })).toBeInTheDocument();
    await frames();
    expect(shown()).toEqual(["finished-workout"]);
  });
});
