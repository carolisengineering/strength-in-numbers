import { cleanup, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { localStorageAdapter } from "../../storage/storage";
import { auth } from "../../test/authStub";
import { USER_ID } from "../../test/env";
import { setPosts } from "../../test/sessionHelpers";
import { renderTwoTabs } from "../../test/twoTabs";
import { createWorkoutFake } from "../../test/workoutFake";
import { makeWorkoutDetail } from "../../test/workoutFixtures";
import { cleanupApp, prepareApp } from "../../test/workoutHarness";
import { outboxKey } from "../workouts/outbox/outbox";

afterEach(() => {
  cleanup();
  cleanupApp();
});

const KEY = "30000000-0000-4000-8000-0000000000c1";

describe("06.6 Review focus 4 — Sign out in the tab that doesn't send", () => {
  it("B's guard asks A to send now; A sends the queued set, and B signs out without the warning", async () => {
    const w = makeWorkoutDetail({ exercises: [{ modality: "weight_reps", name: "X" }] });
    const fake = createWorkoutFake({ active: w });
    prepareApp({ auth, fake });
    // One set, tried once and backing off for a minute: nothing sends it until someone asks.
    localStorageAdapter().set(
      outboxKey(USER_ID),
      JSON.stringify({
        v: 1,
        userId: USER_ID,
        idMap: {},
        ops: [
          {
            id: "op-1",
            kind: "create",
            workoutId: w.id,
            workoutExerciseId: w.exercises[0]!.id,
            userId: USER_ID,
            status: "queued",
            attempted: true,
            attempts: 1,
            nextAttemptAt: Date.now() + 60_000,
            enqueuedAt: Date.now(),
            target: { clientGeneratedId: KEY },
            body: { clientGeneratedId: KEY, weight: 60, weightUnit: "kg", reps: 5, isComplete: true },
          },
        ],
      }),
    );
    const t = renderTwoTabs("/app/profile");
    await t.A.view.findByRole("button", { name: "Sign out" }, { timeout: 4000 });
    const signOut = await t.B.view.findByRole("button", { name: "Sign out" }, { timeout: 4000 });
    expect(t.locks.holder(`sin:outbox-sender:${USER_ID}`)).toBe("A");
    expect(setPosts(fake)).toHaveLength(0);

    await t.B.user.click(signOut);
    await waitFor(() => expect(auth.state.logout).toHaveBeenCalledTimes(1));
    expect(auth.state.logout).toHaveBeenCalledWith({ logoutParams: { returnTo: window.location.origin } });
    expect(setPosts(fake)).toHaveLength(1);
    expect(fake.state.active!.exercises[0]!.sets.map((s) => s.clientGeneratedId)).toEqual([KEY]);
    expect(screen.queryByText(/hasn't sent/)).toBeNull();
  });
});
