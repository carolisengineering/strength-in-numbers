import { act, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { API_BASE_URL } from "./env";
import { makeSet, makeWorkoutDetail } from "./workoutFixtures";
import { createWorkoutFake } from "./workoutFake";
import { cleanupApp, prepareApp, renderApp, startLiveSession, type LiveSessionOptions } from "./workoutHarness";
import { auth } from "./authStub";

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => cleanupApp());

describe("startLiveSession", () => {
  it("minor 941: fakeOptions can't name the active workout", () => {
    const options: LiveSessionOptions = {
      // @ts-expect-error minor 941: the built workout is the fake's active one
      fakeOptions: { active: null },
    };
    expect(options.fakeOptions).toBeDefined();
  });

  it("shows the live workout, and returns it with its exercises in order", async () => {
    const { active, fake, router } = await startLiveSession(auth, {
      exercises: [
        { modality: "weight_reps", name: "Squat" },
        { modality: "weight_reps", name: "Row" },
      ],
    });
    expect(screen.getByRole("heading", { name: "Workout" })).toBeInTheDocument();
    expect(active.exercises.map((e) => e.exerciseNameSnapshot)).toEqual(["Squat", "Row"]);
    expect(router.state.location.pathname).toBe("/app/workouts");
    expect(fake.requests.some((r) => r.method === "GET" && r.path === "/v1/workouts/active")).toBe(true);
  });

  it("defaults the unit preference to kg, as prepareApp does", async () => {
    await startLiveSession(auth, {
      exercises: [{ modality: "weight_reps", name: "Squat", sets: [makeSet({ setNumber: 1, weight: 60, reps: 8 })] }],
    });
    // A logged set shows its own unit, so the screen can't tell the profile's default; the served profile can.
    const response = await fetch(`${API_BASE_URL}/v1/me`, { headers: { authorization: "Bearer test-token" } });
    expect(((await response.json()) as { unitPreference: string }).unitPreference).toBe("kg");
  });

  it("passes fakeOptions to the fake", async () => {
    const earlier = makeWorkoutDetail({ endedAt: "2026-10-01T10:00:00.000Z", exercises: [{ modality: "weight_reps", name: "Bench" }] });
    await startLiveSession(auth, { exercises: [{ modality: "weight_reps", name: "Squat" }], fakeOptions: { finished: [earlier] } });
    const response = await fetch(`${API_BASE_URL}/v1/workouts/${earlier.id}`, { headers: { authorization: "Bearer test-token" } });
    expect(response.status).toBe(200);
    expect(((await response.json()) as { id: string }).id).toBe(earlier.id);
  });

  it("builds the workout from whole detail options, with a catalog", async () => {
    const { active } = await startLiveSession(auth, {
      detail: { routineName: "Push A", exercises: [{ modality: "weight_reps", name: "Bench" }] },
      catalog: [],
    });
    expect(active.routineName).toBe("Push A");
    expect(active.exercises.map((e) => e.exerciseNameSnapshot)).toEqual(["Bench"]);
    expect(screen.getByRole("heading", { name: "Workout" })).toBeInTheDocument();
  });
});

describe("minor 846 — renderApp starts on path above earlier entries", () => {
  it("Review Focus 1: the state is path's, the entries are plain, and Back lands on the last entry", async () => {
    prepareApp({ auth, fake: createWorkoutFake() });
    const { router } = renderApp("/app/history", { from: "test" }, { entries: ["/app/workouts", "/app/exercises"] });
    expect(router.state.location.pathname).toBe("/app/history");
    expect(router.state.location.state).toEqual({ from: "test" });

    await act(() => router.navigate(-1));
    expect(router.state.location.pathname).toBe("/app/exercises");
    expect(router.state.location.state).toBeNull();
  });
});
