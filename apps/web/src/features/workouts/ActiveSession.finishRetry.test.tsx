import { act, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { localStorageAdapter } from "../../storage/storage";
import { USER_ID } from "../../test/catalogHarness";
import { finishButton } from "../../test/sessionHelpers";
import { makeSet, type ExerciseSpec } from "../../test/workoutFixtures";
import { cleanupApp, startLiveSession } from "../../test/workoutHarness";
import { stubOnline } from "../../test/onlineStub";
import { auth } from "../../test/authStub";
import { beginFinishTap } from "./finishTap";
import { incompleteAtTap } from "./messages";
import { outboxKey } from "./outbox/outbox";
import { WORKOUT_KEYS } from "./queries";

// The only seam to the finish's programming-error catch.
vi.mock("./finishTap", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./finishTap")>();
  return { ...actual, beginFinishTap: vi.fn(actual.beginFinishTap) };
});

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => cleanupApp());
stubOnline();

const oneSet: ExerciseSpec[] = [{ modality: "weight_reps", name: "X", sets: [makeSet({ setNumber: 1, weight: 60, reps: 8 })] }];
const stored = () => (JSON.parse(localStorageAdapter().get(outboxKey(USER_ID)) ?? '{"ops":[]}') as { ops: { id: string; kind: string; status: string }[] }).ops;

describe("minor 1215 — the finish banner's Try again acts on the workout on screen now", () => {
  it("minor 1215: Try again after a thrown finish checks the workout on screen now", async () => {
    const { fake, active, user, queryClient } = await startLiveSession(auth, { exercises: oneSet });
    vi.mocked(beginFinishTap).mockImplementationOnce(() => {
      throw new Error("boom");
    });
    await user.click(finishButton());
    await user.click(within(screen.getByRole("dialog", { name: "Finish workout?" })).getByRole("button", { name: "Finish" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't finish — try again");

    // The workout on screen changes under the banner: its one set is no longer complete.
    const [exercise] = active.exercises;
    fake.state.active = { ...active, exercises: [{ ...exercise!, sets: [{ ...exercise!.sets[0]!, reps: null }] }] };
    await act(() => queryClient.refetchQueries({ queryKey: WORKOUT_KEYS.active }));

    await user.click(within(screen.getByRole("alert")).getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(incompleteAtTap(1));
    expect(stored().some((o) => o.kind === "finish")).toBe(false);
  });
});
