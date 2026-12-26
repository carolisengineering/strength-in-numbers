import { render, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, describe, expect, it } from "vitest";

import { SESSION_ENDED_KEY } from "../storage/clearUserData";
import { localStorageAdapter } from "../storage/storage";
import { setTabsForTests } from "../storage/tabs";
import { API_BASE_URL, ME } from "../test/env";
import { server } from "../test/msw/server";
import { createWorkoutFake } from "../test/workoutFake";
import { TabsContext } from "../storage/TabsContext";
import { auth } from "../test/authStub";
import { quiet } from "../test/quiet";
import { fakeTabBus, immediateTabLocks } from "../test/tabFakes";
import { cleanupApp, deferred, prepareApp, renderApp, startLiveSession } from "../test/workoutHarness";
import { DRAFTS_KEY } from "../features/workouts/drafts/draftStore";
import { CrossTabSignOut } from "./CrossTabSignOut";

afterEach(() => {
  localStorageAdapter().remove(SESSION_ENDED_KEY);
  cleanupApp();
});

function receiver() {
  const bus = fakeTabBus();
  const A = bus.tab(immediateTabLocks(), "A");
  const B = bus.tab(immediateTabLocks(), "B");
  const router = createMemoryRouter(
    [
      { path: "/app", element: <CrossTabSignOut /> },
      { path: "/", element: <p>Front door</p> },
    ],
    { initialEntries: ["/app"] },
  );
  render(
    <TabsContext.Provider value={B.tabs}>
      <RouterProvider router={router} />
    </TabsContext.Provider>,
  );
  return { router, post: (message: unknown) => A.tabs.channel("sin:session").post(message) };
}

describe("06.6 AC24 — a tab that hears signed-out signs out too", () => {
  it("calls Auth0's logout({ openUrl: false }) once and goes to the front door", async () => {
    const { router, post } = receiver();
    post({ type: "signed-out" });
    await waitFor(() => expect(router.state.location.pathname).toBe("/"));
    expect(auth.state.logout).toHaveBeenCalledTimes(1);
    expect(auth.state.logout).toHaveBeenCalledWith({ openUrl: false });
    expect(screen.getByText("Front door")).toBeInTheDocument();
  });

  it("another message, or a malformed one, does nothing", async () => {
    const { router, post } = receiver();
    post({ type: "handoff" });
    post({ type: "signed-out", extra: 1 });
    post("signed-out");
    await Promise.resolve();
    await Promise.resolve();
    expect(router.state.location.pathname).toBe("/app");
    expect(auth.state.logout).not.toHaveBeenCalled();
  });
});

describe("06.6 AC25 — ProtectedLayout removes the marker once me has loaded", () => {
  it("a sign-in after a sign-out elsewhere: the marker goes, and the session's drafts are stored again", async () => {
    localStorageAdapter().set(SESSION_ENDED_KEY, "1");
    const { user } = await startLiveSession(auth, { exercises: [{ modality: "weight_reps", name: "X" }] });
    expect(localStorageAdapter().get(SESSION_ENDED_KEY)).toBeNull();
    const reps = within(screen.getByRole("article", { name: "X" })).getByLabelText("Reps");
    await user.clear(reps);
    await user.type(reps, "7");
    await waitFor(() => expect(localStorageAdapter().get(DRAFTS_KEY) ?? "").toContain('"reps":"7"'));
    await quiet();
  });
});

describe("06.6 AC24, AC25 — a tab still loading hears the sign-out too", () => {
  it("code review: signed out elsewhere while me loads: this tab signs out, and me landing later leaves the marker", async () => {
    const bus = fakeTabBus();
    const A = bus.tab(immediateTabLocks(), "A");
    setTabsForTests(bus.tab(immediateTabLocks(), "B").tabs);
    prepareApp({ auth, fake: createWorkoutFake({ active: null }) });
    const me = deferred<void>();
    server.use(
      http.get(`${API_BASE_URL}/v1/me`, async () => {
        await me.promise;
        return HttpResponse.json(ME);
      }),
    );
    renderApp("/app/workouts");
    expect(await screen.findByText("Loading your account…")).toBeInTheDocument();
    localStorageAdapter().set(SESSION_ENDED_KEY, "1");
    A.tabs.channel("sin:session").post({ type: "signed-out" });
    await waitFor(() => expect(auth.state.logout).toHaveBeenCalledWith({ openUrl: false }));
    me.resolve();
    await quiet();
    expect(localStorageAdapter().get(SESSION_ENDED_KEY)).toBe("1");
  });
});
