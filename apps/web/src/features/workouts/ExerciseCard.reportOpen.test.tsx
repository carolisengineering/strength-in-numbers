import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// Minor 781: the card's real report runs. Minor 795: the test records what the real hook handed the card's `onChange`,
// not what the card passed in, so a close the hook never reports fails it. One wrapper per `onChange` (a WeakMap), so
// the hook's effect sees a stable callback and runs only when the card's own does.
const report = vi.hoisted(() => ({ reported: [] as boolean[], wrapped: new WeakMap<(open: boolean) => void, (open: boolean) => void>() }));
const recording = (onChange: (open: boolean) => void): ((open: boolean) => void) => {
  let wrapper = report.wrapped.get(onChange);
  if (wrapper === undefined) {
    wrapper = (open: boolean) => {
      report.reported.push(open);
      onChange(open);
    };
    report.wrapped.set(onChange, wrapper);
  }
  return wrapper;
};
vi.mock("./useReportOpen", async (importActual) => {
  const actual = await importActual<typeof import("./useReportOpen")>();
  return {
    useReportOpen: (open: boolean, onChange?: (open: boolean) => void) => actual.useReportOpen(open, onChange && recording(onChange)),
  };
});

import { makeSet, makeWorkoutDetail } from "../../test/workoutFixtures";
import { createWorkoutFake } from "../../test/workoutFake";
import { cleanupApp, prepareApp, renderApp } from "../../test/workoutHarness";
import { card } from "../../test/sessionHelpers";
import { sheetRow } from "../../test/sheetHelpers";
import { auth } from "../../test/authStub";

afterEach(() => {
  report.reported.length = 0;
  cleanupApp();
});

describe("minor 781 — the card reports its sheet through useReportOpen", () => {
  it("minor 781: the card reports its set sheet through useReportOpen", async () => {
    const fake = createWorkoutFake({
      active: makeWorkoutDetail({ exercises: [{ modality: "weight_reps", name: "Bench press", sets: [makeSet({ setNumber: 1, weight: 60, reps: 5 })] }] }),
    });
    prepareApp({ auth, fake });
    const { user } = renderApp("/app/workouts");
    await screen.findByRole("heading", { name: "Workout" });
    expect(report.reported).toEqual([]);
    await user.click(within(card("Bench press")).getByRole("button", { name: /60 kg × 5/ }));
    await screen.findByRole("dialog", { name: /^Set 1/ });
    expect(report.reported).toEqual([true]);
    expect(report.reported).toEqual([true]); // minor 795: no close before Cancel
    await user.click(sheetRow().getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: /^Set 1/ })).toBeNull());
    await waitFor(() => expect(report.reported).toEqual([true, false]));
  });
});
