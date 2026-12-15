import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CreateSet, SetEntry } from "@sin/core";

import { observability } from "../../test/observabilityStub";
import { fakeClient, makeQueryClient, wrapperWith } from "../../test/workoutHarness";
import { makeSet, makeWorkoutDetail } from "../../test/workoutFixtures";
import { EntryRow, type LoggedEvent } from "./EntryRow";

// The draft store's clear is the after-save step made to throw here; the restore read stays real.
vi.mock("./drafts/useDraftPersistence", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./drafts/useDraftPersistence")>();
  return {
    ...actual,
    useDraftPersistence: () => ({
      clear: () => {
        throw new TypeError("clear failed");
      },
    }),
  };
});

afterEach(() => cleanup());

const EXERCISE = makeWorkoutDetail({ exercises: [{ modality: "weight_reps", name: "Bench", sets: [makeSet({ setNumber: 1, weight: 60, reps: 8, weightKg: 60 })] }] }).exercises[0]!;
const saved = (body: CreateSet): Promise<SetEntry> =>
  Promise.resolve(makeSet({ setNumber: 2, weight: body.weight, reps: body.reps, setType: body.setType, clientGeneratedId: body.clientGeneratedId }));

describe("minor 1332 (refactor 2 PR 3b §4.4) — a fault in the row's own after-save steps", () => {
  it("is reported as after-log, shows no failed log, and onLogged still runs", async () => {
    const onLogged = vi.fn<(event: LoggedEvent) => void>();
    render(<EntryRow exercise={EXERCISE} unitPreference="kg" onGone={vi.fn()} onLogged={onLogged} logExtra />, {
      wrapper: wrapperWith(makeQueryClient(), fakeClient({ createSet: (_id, body) => saved(body) })),
    });
    fireEvent.click(screen.getByRole("button", { name: /^Log / }));
    await waitFor(() => expect(onLogged).toHaveBeenCalledTimes(1));
    expect(observability.reportError.mock.calls).toEqual([[expect.any(TypeError), { source: "workouts", op: "after-log" }]]);
    expect(screen.queryByText(/Couldn't log set/)).toBeNull();
  });
});
