// Workouts accessibility, the edit screen: sets, Change Time and sections (refactor 2 PR 8a: split from a11y.test.tsx by area).
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { makeSet, makeWorkoutDetail } from "../../test/workoutFixtures";
import { createWorkoutFake, problemResponse } from "../../test/workoutFake";
import { prepareApp, renderApp } from "../../test/workoutHarness";
import { card, deleteSetIn, optionsButton } from "../../test/sessionHelpers";
import { auth } from "../../test/authStub";
import { setup, registerA11ySetup } from "./a11y.shared";

registerA11ySetup();

describe("18.0 AC44 — the edit screen is accessible (component level)", () => {
  async function editScreen(sets = [makeSet({ setNumber: 1, weight: 60, reps: 8 }), makeSet({ setNumber: 2, weight: 80, reps: 5 })]) {
    const workout = makeWorkoutDetail({ endedAt: "2026-10-02T11:00:00.000Z", exercises: [{ modality: "weight_reps", name: "Bench Press", sets }] });
    const fake = createWorkoutFake({ finished: [workout] });
    prepareApp({ auth, fake });
    const app = renderApp(`/app/history/${workout.id}/edit`);
    await screen.findByRole("heading", { level: 1, name: "Edit workout" });
    return { fake, ...app };
  }

  it("one h1, the cards as h2; the banner is not a live region; one polite status line", async () => {
    await editScreen();
    expect(screen.getAllByRole("heading", { level: 1 }).map((h) => h.textContent)).toEqual(["Edit workout"]);
    expect(within(screen.getByRole("article", { name: "Bench Press" })).getByRole("heading", { level: 2, name: "Bench Press" })).toBeInTheDocument();
    const banner = screen.getByText(/^Editing .* workout$/);
    expect(banner).not.toHaveAttribute("role");
    expect(banner).not.toHaveAttribute("aria-live");
    expect(screen.getAllByRole("status")).toEqual([screen.getByTestId("edit-announcement")]);
  });

  it("the edit and Add set sheets label every control; a field error is an alert tied to its input", async () => {
    const { user, fake } = await editScreen();
    await user.click(within(card("Bench Press")).getByRole("button", { name: /80 kg × 5/ }));
    const editSheet = screen.getByRole("dialog", { name: /^Set 2/ });
    for (const control of editSheet.querySelectorAll("input, select, textarea")) expect(control).toHaveAccessibleName();
    fake.failNext({ method: "PATCH", path: /\/v1\/sets\// }, () => problemResponse(422, "validation-error", { errors: [{ path: "reps", message: "Required" }] }));
    await user.clear(within(editSheet).getByLabelText("Reps"));
    await user.type(within(editSheet).getByLabelText("Reps"), "6");
    await user.click(within(editSheet).getByRole("button", { name: "Save" }));
    const reps = within(editSheet).getByLabelText("Reps");
    await vi.waitFor(() => expect(reps).toHaveAccessibleDescription(/Required/));
    await user.click(within(editSheet).getByRole("button", { name: "Close" }));
    await user.click(within(card("Bench Press")).getByRole("button", { name: "Add set to Bench Press" }));
    const addSheet = screen.getByRole("dialog", { name: "New set · Bench Press" });
    for (const control of addSheet.querySelectorAll("input, select, textarea")) expect(control).toHaveAccessibleName();
  });

  it("the last-set dialog starts on Cancel (Keep it)", async () => {
    const { user } = await editScreen([makeSet({ setNumber: 1, weight: 60, reps: 8 })]);
    await user.click(within(card("Bench Press")).getByRole("button", { name: /60 kg × 8/ }));
    await deleteSetIn(user, screen.getByRole("dialog", { name: /^Set 1/ }));
    const dialog = await screen.findByRole("dialog", { name: "Delete this whole workout instead?" });
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Keep it" }));
  });
});

describe("18.0 AC44 — Change Time is accessible (component level)", () => {
  it("live: one Change Time button; every sheet input is named; Hours and Minutes sit in the group Took; a Took error is an alert tied to both", async () => {
    const { user } = await setup();
    await user.click(screen.getByRole("button", { name: "Change time" }));
    expect(screen.getAllByRole("button", { name: "Change time" })).toHaveLength(1);
    const sheet = screen.getByRole("dialog", { name: "Change time" });
    for (const control of sheet.querySelectorAll("input")) expect(control).toHaveAccessibleName();
    const took = within(sheet).getByRole("group", { name: "Took" });
    const inputs = [within(took).getByLabelText("Hours"), within(took).getByLabelText("Minutes")];
    fireEvent.change(inputs[0]!, { target: { value: "1.5" } });
    await user.click(within(sheet).getByRole("button", { name: "Save time" }));
    const error = within(sheet).getByText("Use whole numbers: hours 0–24, minutes 0–59.");
    expect(error).toHaveAttribute("role", "alert");
    for (const input of inputs) expect(input.getAttribute("aria-describedby")?.split(" ")).toContain(error.id);
  });

  it("edit: one Change Time button; with the sheet open the screen still has one status line", async () => {
    const workout = makeWorkoutDetail({ endedAt: "2026-10-02T11:00:00.000Z", exercises: [{ modality: "weight_reps", name: "Bench Press", sets: [makeSet({ setNumber: 1 })] }] });
    const fake = createWorkoutFake({ finished: [workout] });
    prepareApp({ auth, fake });
    const { user } = renderApp(`/app/history/${workout.id}/edit`);
    await screen.findByRole("heading", { level: 1, name: "Edit workout" });
    expect(screen.getAllByRole("button", { name: "Change time" })).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "Change time" }));
    expect(screen.getAllByRole("status")).toEqual([screen.getByTestId("edit-announcement")]);
  });
});

describe("10.6 AC25 — the edit screen's section controls, accessibly", () => {
  async function editWithSections() {
    const workout = makeWorkoutDetail({
      endedAt: "2026-10-02T11:00:00.000Z",
      sections: [{ name: "Warm-up", notes: "5 min rower" }, { name: "Cooldown", addedInWorkout: true }],
      exercises: [
        { modality: "weight_reps", name: "Row Erg", sectionIndex: 0, sets: [makeSet({ setNumber: 1 })] },
        { modality: "weight_reps", name: "Bench", sectionIndex: null, sets: [makeSet({ setNumber: 1 })] },
      ],
    });
    const fake = createWorkoutFake({ finished: [workout] });
    prepareApp({ auth, fake });
    const app = renderApp(`/app/history/${workout.id}/edit`);
    await screen.findByRole("heading", { level: 1, name: "Edit workout" });
    return { fake, ...app };
  }

  it("headings are regions named by their h2 with unique Edit names; the empty line, the line and the list end are present", async () => {
    await editWithSections();
    expect(screen.getAllByRole("button", { name: /^Edit section / }).map((b) => b.getAttribute("aria-label"))).toEqual([
      "Edit section Warm-up",
      "Edit section Cooldown",
    ]);
    expect(within(screen.getByRole("region", { name: "Cooldown" })).getByText("No exercises yet.")).toBeInTheDocument();
    expect(screen.getByText("Cooldown", { selector: "strong" })).toBeInTheDocument();
    const addSection = screen.getByRole("button", { name: "Add section" });
    expect(addSection.parentElement).toBe(screen.getByRole("button", { name: "Add exercise" }).parentElement);
  });

  it("the Edit section sheet: a labeled dialog with labeled fields and the hint linked", async () => {
    const { user } = await editWithSections();
    await user.click(screen.getByRole("button", { name: "Edit section Warm-up" }));
    const dialog = screen.getByRole("dialog", { name: "Edit section" });
    for (const control of dialog.querySelectorAll("input, textarea")) expect(control).toHaveAccessibleName();
    expect(within(dialog).getByLabelText("Note")).toHaveAccessibleDescription("Anything beyond sets and reps.");
  });

  it("Options: the Section select is labeled", async () => {
    const { user } = await editWithSections();
    await user.click(optionsButton("Bench"));
    expect(within(card("Bench")).getByRole("combobox", { name: "Section" })).toBeInTheDocument();
  });

  it("the remove confirm focuses Cancel; success goes to the edit screen's status line, never an alert", async () => {
    const { user } = await editWithSections();
    await user.click(screen.getByRole("button", { name: "Edit section Cooldown" }));
    await user.click(within(screen.getByRole("dialog", { name: "Edit section" })).getByRole("button", { name: "Remove section" }));
    const confirm = screen.getByRole("dialog", { name: "Remove Cooldown?" });
    expect(within(confirm).getByRole("button", { name: "Cancel" })).toHaveFocus();
    await user.click(within(confirm).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(screen.getByTestId("edit-announcement")).toHaveTextContent("Section removed"));
    expect(screen.getByTestId("edit-announcement")).toHaveAttribute("role", "status");
    expect(screen.queryAllByRole("alert").filter((a) => /Section/.test(a.textContent ?? ""))).toEqual([]);
  });

  it("the edit screen's list end lets its buttons wrap and the limit line is muted text", () => {
    // Minor 828: the list end's rule lives with the list.
    const listCss = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "ExerciseList.module.css"), "utf8");
    expect(listCss).toMatch(/\.listEnd \{[^}]*flex-wrap: wrap/);
    expect(listCss).toMatch(/\.limit \{[^}]*color: var\(--color-muted\)/);
  });
});
