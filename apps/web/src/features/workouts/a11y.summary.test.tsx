// Workouts accessibility, the summary: the record ledger and Details (refactor 2 PR 8a: split from a11y.test.tsx by area).
import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { makePersonalRecord, makeSet, makeWorkoutDetail } from "../../test/workoutFixtures";
import { createWorkoutFake } from "../../test/workoutFake";
import { prepareApp, renderApp } from "../../test/workoutHarness";
import { auth } from "../../test/authStub";
import { css, registerA11ySetup } from "./a11y.shared";

registerA11ySetup();

describe("17.6 AC17 / 17.2 AC30 — the ledger is accessible", () => {
  it("heading order is h1 then h2 then h3, a row holds no link or button, and the gain is text", async () => {
    const workout = makeWorkoutDetail({ endedAt: "2026-10-02T11:00:00.000Z", exercises: [{ modality: "weight_reps", name: "Bench Press", sets: [makeSet()] }] });
    const e = workout.exercises[0]!;
    const mine = (o: Record<string, unknown>) => makePersonalRecord({ workoutId: workout.id, exerciseId: e.exerciseId, sourceExerciseId: e.exerciseId, exerciseName: "Bench Press", sourceSetId: e.sets[0]!.id, ...o });
    prepareApp({
      auth,
      fake: createWorkoutFake({
        finished: [workout],
        records: [mine({ recordType: "heaviest_weight", value: 102.5, previousValue: 100 }), mine({ recordType: "best_est_1rm", value: 120, previousValue: null })],
      }),
    });
    renderApp(`/app/workouts/${workout.id}`);
    const block = await screen.findByRole("region", { name: "New record" });
    const levels = within(screen.getByRole("main")).getAllByRole("heading").map((h) => Number(h.tagName.slice(1)));
    expect(levels[0]).toBe(1);
    expect(levels.indexOf(2)).toBeLessThan(levels.indexOf(3));
    const lift = within(block).getByRole("heading", { level: 3, name: "Bench Press" }).closest("li")!;
    expect(within(lift).queryByRole("link")).toBeNull();
    expect(within(lift).queryByRole("button")).toBeNull();
    expect(within(block).getByText("+2.5 kg")).toBeInTheDocument(); // the gain is text, not a color
    expect(within(block).getByText("Heaviest weight: was 100 kg, now 102.5 kg, up 2.5 kg")).toBeInTheDocument();
  });
});

describe("18.0 AC57 — Details accessible", () => {
  it("the sheet labels both fields and ties an error to its control; long text wraps on the summary", async () => {
    const notes = "x".repeat(4000);
    const workout = makeWorkoutDetail({ endedAt: "2026-10-02T11:00:00.000Z", title: "T".repeat(120), notes, exercises: [{ modality: "weight_reps", name: "Bench Press", sets: [makeSet()] }] });
    const fake = createWorkoutFake({ finished: [workout] });
    prepareApp({ auth, fake });
    const { user } = renderApp(`/app/history/${workout.id}/edit`);
    await screen.findByRole("heading", { level: 1, name: "Edit workout" });
    await user.click(screen.getByRole("button", { name: "Edit details" }));
    const sheet = screen.getByRole("dialog", { name: "Details" });
    const title = within(sheet).getByLabelText("Title");
    expect(within(sheet).getByLabelText("Notes")).toHaveAccessibleName("Notes");
    await user.type(title, "x");
    await user.click(within(sheet).getByRole("button", { name: "Save details" }));
    expect(title).toHaveAccessibleDescription(/Title can be at most 120 characters\./);
    await user.click(within(sheet).getByRole("button", { name: "Close" }));
    await user.click(screen.getByRole("button", { name: "Done" }));
    await screen.findByRole("heading", { name: "Workout summary" });
    const shownTitle = screen.getByText("T".repeat(120));
    const shownNotes = screen.getByText(notes);
    expect(shownTitle.className).toMatch(/title/);
    expect(shownNotes.className).toMatch(/notes/);
    expect(css["WorkoutText.module.css"]).toMatch(/\.title\s*\{[^}]*overflow-wrap:\s*anywhere/);
    expect(css["WorkoutText.module.css"]).toMatch(/\.notes\s*\{[^}]*white-space:\s*pre-wrap[^}]*overflow-wrap:\s*anywhere/);
  });
});
