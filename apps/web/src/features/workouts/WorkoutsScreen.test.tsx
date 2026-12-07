import { focusManager } from "@tanstack/react-query";
import { act, screen, waitFor, within } from "@testing-library/react";
import { http } from "msw";
import { afterEach, describe, expect, it } from "vitest";

import type { UserEvent } from "@testing-library/user-event";
import type { WorkoutDetail } from "@sin/core";

import { API_BASE_URL } from "../../test/catalogHarness";
import { server } from "../../test/msw/server";
import { discardWorkout, optionsButton } from "../../test/sessionHelpers";
import { makeSet, makeWorkoutDetail } from "../../test/workoutFixtures";
import { createWorkoutFake, problemResponse, type WorkoutFake } from "../../test/workoutFake";
import { cleanupApp, deferred, prepareApp, renderApp, startLiveSession } from "../../test/workoutHarness";
import { auth } from "../../test/authStub";
import { WORKOUT_KEYS } from "./queries";
import { GONE_NOTICE, RESUMED_NOTICE } from "./WorkoutsScreen";

const ACTIVE_URL = `${API_BASE_URL}/v1/workouts/active`;
const activeReads = (fake: WorkoutFake) =>
  fake.requests.filter((r) => r.method === "GET" && r.path === "/v1/workouts/active").length;

afterEach(() => {
  focusManager.setFocused(undefined);
  cleanupApp();
});

describe("AC15 — /app/workouts states", () => {
  it("shows a spinner while the active query is pending", async () => {
    const fake = createWorkoutFake();
    prepareApp({ auth, fake });
    const gate = deferred<void>();
    server.use(
      http.get(ACTIVE_URL, async () => {
        await gate.promise;
        return problemResponse(404, "not-found");
      }),
    );

    renderApp("/app/workouts");

    expect(await screen.findByText("Loading your workout…")).toBeInTheDocument();
    gate.resolve();
    expect(await screen.findByRole("button", { name: "Start empty workout" })).toBeInTheDocument();
  });

  it("404 from /active is not an error: it shows the Start screen", async () => {
    const fake = createWorkoutFake();
    prepareApp({ auth, fake });

    renderApp("/app/workouts");

    expect(await screen.findByRole("heading", { name: "Start a workout" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start empty workout" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("200 shows the session", async () => {
    const fake = createWorkoutFake({ active: makeWorkoutDetail() });
    prepareApp({ auth, fake });

    renderApp("/app/workouts");

    expect(await screen.findByRole("heading", { name: "Workout" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Start empty workout" })).not.toBeInTheDocument();
  });

  it("any other failure shows an in-shell notice with the request id and a Try again that refetches", async () => {
    const fake = createWorkoutFake();
    prepareApp({ auth, fake });
    fake.failNext({ method: "GET", path: /\/v1\/workouts\/active$/ }, () => problemResponse(500, "about:blank"));

    const { user } = renderApp("/app/workouts");

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/Couldn't load your workout/);
    expect(alert).toHaveTextContent(/Request ID: /);
    expect(screen.getByTestId("app-shell")).toContainElement(alert); // in-shell, not a full-page gate

    await user.click(screen.getByRole("button", { name: "Try again" }));

    expect(await screen.findByRole("button", { name: "Start empty workout" })).toBeInTheDocument();
    expect(activeReads(fake)).toBe(2);
  });

  it("a failed background refetch keeps the session on screen with its unlogged draft (final review C1)", async () => {
    const fake = createWorkoutFake({
      active: makeWorkoutDetail({ exercises: [{ modality: "weight_reps", name: "X" }] }),
    });
    prepareApp({ auth, fake });
    const { user } = renderApp("/app/workouts");
    await screen.findByRole("heading", { name: "Workout" });
    await user.type(screen.getByLabelText("Weight"), "61");
    fake.failNext({ method: "GET", path: /\/v1\/workouts\/active$/ }, () => problemResponse(500, "about:blank"));

    // The lifter switches to the music app and back on a flaky connection.
    focusManager.setFocused(false);
    focusManager.setFocused(true);

    expect(await screen.findByText(/Couldn't refresh your workout/)).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Workout" })).toBeInTheDocument();
    expect(screen.getByLabelText("Weight")).toHaveValue("61"); // the unlogged draft survived
    expect(screen.queryByText("Couldn't load your workout.")).not.toBeInTheDocument();
  });

  it("refetches on window focus (a phone returning from another app)", async () => {
    const fake = createWorkoutFake();
    prepareApp({ auth, fake });
    renderApp("/app/workouts");
    await screen.findByRole("button", { name: "Start empty workout" });
    expect(activeReads(fake)).toBe(1);

    // TanStack Query v5 learns about focus from `visibilitychange`; drive its focus manager directly.
    focusManager.setFocused(false);
    focusManager.setFocused(true);

    await waitFor(() => expect(activeReads(fake)).toBe(2));
  });

  it("refetches on remount, and shows a workout that appeared while the lifter was away", async () => {
    const fake = createWorkoutFake();
    prepareApp({ auth, fake });
    const { router } = renderApp("/app/workouts");
    await screen.findByRole("button", { name: "Start empty workout" });

    await router.navigate("/app/profile");
    await screen.findByRole("heading", { name: "Profile" });
    fake.state.active = makeWorkoutDetail(); // started on another device meanwhile
    await router.navigate("/app/workouts");

    expect(await screen.findByRole("heading", { name: "Workout" })).toBeInTheDocument();
    expect(activeReads(fake)).toBe(2);
  });
});

describe("10.0 AC23 — one-time notices from router state", () => {
  it.each([
    ["routine-gone", "That routine no longer exists"],
    ["routine-not-applied", "You already had a workout in progress — resumed it. The routine wasn't applied."],
  ])("%s shows once, dismissibly", async (notice, text) => {
    prepareApp({ auth, fake: createWorkoutFake() });
    // Start elsewhere so the navigation mounts WorkoutsScreen fresh, as the preview's navigate does.
    const { router, user } = renderApp("/app/history");
    await act(() => router.navigate("/app/workouts", { state: { notice } }));
    const status = await screen.findByText(text);
    await user.click(within(status.closest("[role=status]")!).getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText(text)).toBeNull();
  });

  it("ignores an unknown value", async () => {
    prepareApp({ auth, fake: createWorkoutFake() });
    const { router } = renderApp("/app/history");
    await act(() => router.navigate("/app/workouts", { state: { notice: "bogus" } }));
    await screen.findByRole("button", { name: "Start empty workout" });
    expect(screen.queryByRole("status", { name: /./ })).toBeNull();
  });
});

const X = { modality: "weight_reps" as const, name: "X", sets: [makeSet({ setNumber: 1 })] };

/** Remove X through its card's Options, as the hardening file's gone-notice test does. */
async function removeX(user: UserEvent): Promise<void> {
  await user.click(optionsButton("X"));
  await user.click(within(screen.getByRole("article", { name: "X" })).getByRole("button", { name: "Remove exercise" }));
  await user.click(within(await screen.findByRole("dialog", { name: /^Remove X/ })).getByRole("button", { name: "Remove" }));
}

/** #442's gate: the first `GET /active` after this waits for `gate`; later ones go on to the fake. */
function holdNextActiveRead() {
  const gate = deferred<void>();
  let n = 0;
  server.use(
    http.get(ACTIVE_URL, async () => {
      n += 1;
      if (n > 1) return undefined;
      await gate.promise;
      return undefined; // on to the fake
    }),
  );
  return { gate, held: () => n };
}

describe("minor 1084 — dismissing another notice keeps the coming gone notice", () => {
  it('minor 1084: Dismiss on "resumed" while the hand-back\'s read is out; once it lands, Start says the workout was finished or removed', async () => {
    const fake = createWorkoutFake();
    prepareApp({ auth, fake });
    const { user, queryClient } = renderApp("/app/workouts");
    const start = await screen.findByRole("button", { name: "Start empty workout" });
    fake.state.active = makeWorkoutDetail({ exercises: [X] });
    await user.click(start);
    expect(await screen.findByText(RESUMED_NOTICE)).toBeInTheDocument();
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));

    const { gate, held } = holdNextActiveRead();
    fake.failNext({ method: "DELETE", path: /\/workout-exercises\// }, () => problemResponse(409, "workout-finished"));
    fake.state.active = null;
    await removeX(user);
    await waitFor(() => expect(held()).toBe(1));
    expect(screen.getByText(RESUMED_NOTICE)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText(RESUMED_NOTICE)).toBeNull();

    gate.resolve();
    expect(await screen.findByRole("heading", { name: "Start a workout" })).toBeInTheDocument();
    expect(await screen.findByText(GONE_NOTICE)).toBeInTheDocument();
  });
});

describe("minor 1085 — a workout-finished whose read still shows the workout", () => {
  it("minor 1085: the session stays, and a later own Discard shows Start with no gone notice", async () => {
    const { fake, user, queryClient } = await startLiveSession(auth, { exercises: [X] });
    fake.failNext({ method: "DELETE", path: /\/workout-exercises\// }, () => problemResponse(409, "workout-finished"));
    // `fake.state.active` stays: the server bug 1085 needs (it says finished, then still reads the workout live).
    const reads = activeReads(fake);
    await removeX(user);
    await waitFor(() => expect(activeReads(fake)).toBeGreaterThan(reads));
    await waitFor(() => expect(queryClient.getQueryState(WORKOUT_KEYS.active)?.fetchStatus).toBe("idle"));
    expect(screen.getByRole("heading", { name: "Workout" })).toBeInTheDocument();

    await discardWorkout(user);
    await user.click(within(screen.getByRole("dialog", { name: "Discard this workout?" })).getByRole("button", { name: "Discard" }));
    expect(await screen.findByRole("heading", { name: "Start a workout" })).toBeInTheDocument();
    expect(screen.queryByText(GONE_NOTICE)).toBeNull();
  });

  it("Review Focus 3: a cache write while the hand-back's read is out doesn't forget the gone workout", async () => {
    const { fake, user, queryClient } = await startLiveSession(auth, { exercises: [X] });
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    const { gate, held } = holdNextActiveRead();
    fake.failNext({ method: "DELETE", path: /\/workout-exercises\// }, () => problemResponse(409, "workout-finished"));
    fake.state.active = null;
    await removeX(user);
    await waitFor(() => expect(held()).toBe(1));

    // A set's save writes the cache while the hand-back's read is out; TanStack tells the screen on a later task, so
    // wait for that render before the read lands.
    await act(async () => {
      queryClient.setQueryData<WorkoutDetail | null>(WORKOUT_KEYS.active, (d) => (d ? { ...d } : d));
      await new Promise((r) => setTimeout(r, 20));
    });

    gate.resolve();
    expect(await screen.findByText(GONE_NOTICE)).toBeInTheDocument();
  });

  it("final review: a write that cancels the hand-back's read and writes the workout back doesn't forget the gone workout", async () => {
    const { fake, user, queryClient } = await startLiveSession(auth, { exercises: [X] });
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    const { gate, held } = holdNextActiveRead();
    fake.failNext({ method: "DELETE", path: /\/workout-exercises\// }, () => problemResponse(409, "workout-finished"));
    fake.state.active = null;
    await removeX(user);
    await waitFor(() => expect(held()).toBe(1));

    // As `guardReads` then a write's response do: the read is canceled (back to idle) and the cache is written.
    await act(async () => {
      await queryClient.cancelQueries({ queryKey: WORKOUT_KEYS.active });
      queryClient.setQueryData<WorkoutDetail | null>(WORKOUT_KEYS.active, (d) => (d ? { ...d } : d));
      await new Promise((r) => setTimeout(r, 20));
    });
    gate.resolve();

    await act(() => queryClient.refetchQueries({ queryKey: WORKOUT_KEYS.active }));
    expect(await screen.findByRole("heading", { name: "Start a workout" })).toBeInTheDocument();
    expect(await screen.findByText(GONE_NOTICE)).toBeInTheDocument();
  });
});
